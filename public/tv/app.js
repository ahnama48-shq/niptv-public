"use strict";

const API_BASE = "https://niptv-server.onrender.com";
const MAC_STORAGE_KEY = "nuhi-iptv-mac-address";
const FAVORITES_KEY = "nuhi-iptv-favorites";

function getDeviceMac() {
  const isValidMac = m => typeof m === "string" && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(m.trim());

  // 1. Kontrollo nese eshte ruajtur me pare ne localStorage, Cookie ose window.name
  let saved = null;
  try { saved = localStorage.getItem(MAC_STORAGE_KEY); } catch (e) {}
  if (!isValidMac(saved)) {
    try {
      const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + MAC_STORAGE_KEY + "=([^;]+)"));
      if (m) saved = decodeURIComponent(m[1]);
    } catch (e) {}
  }
  if (!isValidMac(saved) && window.name && window.name.startsWith("NIPTV_MAC:")) {
    saved = window.name.replace("NIPTV_MAC:", "");
  }

  // 2. Nese ka ID native nga pajisja (Android / LG / Samsung), perdore ate
  let nativeSeed = "";
  try {
    if (window.AndroidPlayer && typeof window.AndroidPlayer.getDeviceId === "function") {
      nativeSeed = String(window.AndroidPlayer.getDeviceId() || "");
    } else if (window.AndroidPlayer && typeof window.AndroidPlayer.getMac === "function") {
      const nMac = String(window.AndroidPlayer.getMac() || "").toUpperCase();
      if (isValidMac(nMac)) saved = nMac;
    }
  } catch (e) {}

  let mac = isValidMac(saved) ? saved.trim().toUpperCase() : null;

  // 3. Gjenero MAC deterministik nga hardueri i pajisjes (nuk ndryshon kurre, as me Clear Cache, as kur nderron serverin)
  if (!mac) {
    let gpu = "";
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (gl) {
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        gpu = dbg ? (gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) + "|" + gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
      }
    } catch (e) {}

    const rawFingerprint = [
      nativeSeed,
      navigator.userAgent || "",
      navigator.platform || "",
      navigator.language || "",
      screen.width + "x" + screen.height + "x" + (screen.colorDepth || ""),
      navigator.hardwareConcurrency || "",
      navigator.deviceMemory || "",
      Intl.DateTimeFormat().resolvedOptions().timeZone || "",
      gpu
    ].join("||");

    // Hash FNV-1a 32-bit me 3 fara per 3 bajtet e fundit te MAC-ut
    const hashByte = (str, seed) => {
      let h = seed >>> 0;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return ((h >>> 0) & 0xff).toString(16).padStart(2, "0").toUpperCase();
    };

    const b1 = hashByte(rawFingerprint, 2166136261);
    const b2 = hashByte(rawFingerprint + ":2", 374761393);
    const b3 = hashByte(rawFingerprint + ":3", 668265263);
    mac = `00:1A:79:${b1}:${b2}:${b3}`;
  }

  // 4. Ruaje ne te gjitha shtresat (localStorage + Cookie 10 vjet + window.name)
  try { localStorage.setItem(MAC_STORAGE_KEY, mac); } catch (e) {}
  try { document.cookie = `${MAC_STORAGE_KEY}=${encodeURIComponent(mac)}; path=/; max-age=315360000; SameSite=Lax`; } catch (e) {}
  try { window.name = "NIPTV_MAC:" + mac; } catch (e) {}

  return mac;
}

const DEVICE_MAC = getDeviceMac();

const $ = selector => document.querySelector(selector);

let config = null;
let currentUpdatedAt = null;
let loading = false;
let activeCategory = "__all";
let allChannels = [];
let favorites = new Set();
let currentChannel = null;

function setText(selector, value) {
  const element = $(selector);
  if (element) element.textContent = value;
}

function showHome() {
  $("#pair")?.classList.add("hidden");
  $("#home")?.classList.remove("hidden");
}

function showActivationScreen(titleText, subText) {
  $("#home")?.classList.add("hidden");
  $("#pair")?.classList.remove("hidden");
  setText("#paircode", DEVICE_MAC);
  setText("#deviceid", subText);
  setText("#state", titleText);
}

function showMessage(message) {
  const element = $("#video-message");
  if (element) {
    element.textContent = message;
    element.style.display = "grid";
  }
  if (window.AndroidPlayer) {
    let toast = document.getElementById("niptv-android-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "niptv-android-toast";
      toast.style.cssText = "position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.96);color:#f8fafc;border:1px solid #38bdf8;padding:10px 22px;border-radius:8px;font-size:15px;font-weight:600;z-index:2147483647;box-shadow:0 8px 24px rgba(0,0,0,0.6);pointer-events:none;transition:opacity .2s;";
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.display = "block";
    toast.style.opacity = "1";
    clearTimeout(window._niptvToastTimer);
    window._niptvToastTimer = setTimeout(() => {
      if (toast) toast.style.display = "none";
    }, 3000);
  }
}

function hideMessage() {
  const element = $("#video-message");
  if (element) element.style.display = "none";
  const toast = document.getElementById("niptv-android-toast");
  if (toast) toast.style.display = "none";
}

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]");
    favorites = new Set(saved);
  } catch {
    favorites = new Set();
  }
}

function saveFavorites() {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]));
  } catch (error) {
    console.warn("Could not save favorites:", error);
  }
}

function getChannelKey(channel) {
  return channel.url;
}

function parseM3U(content) {
  const lines = content.split(/\r?\n/);
  const channels = [];
let name = "Channel";
  let group = "";
  let logo = "";
  let tvgId = "";
for (const line of lines) {
    const value = line.trim();
    if (!value) continue;
if (value.startsWith("#EXTINF")) {
      const comma = value.lastIndexOf(",");
      const title = comma >= 0 ? value.slice(comma + 1).trim() : "";
const nameMatch = value.match(/tvg-name="([^"]*)"/i);
      const groupMatch = value.match(/group-title="([^"]*)"/i);
      const logoMatch = value.match(/tvg-logo="([^"]*)"/i);
      const idMatch = value.match(/tvg-id="([^"]*)"/i);
name = title || (nameMatch ? nameMatch[1] : "Channel");
      group = groupMatch ? groupMatch[1].trim() : "Other";
      logo = logoMatch ? logoMatch[1] : "";
      tvgId = idMatch ? idMatch[1] : "";
    } else if (!value.startsWith("#")) {
      channels.push({
        name,
        group: group || "Other",
        logo,
        tvgId,
        url: value
      });
name = "Channel";
      group = "";
      logo = "";
      tvgId = "";
    }
  }
return channels;
}

async function fetchText(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error("Playlist download failed: HTTP " + response.status);
  }
  return response.text();
}

async function getChannels(c) {
  const proxyEndpoint = API_BASE + "/api/device/" + encodeURIComponent(DEVICE_MAC) + "/playlist";
  try {
    if (c && c.mode === "m3u" && c.credentials && c.credentials.url) {
      const directText = await fetchText(c.credentials.url);
      if (directText && directText.includes("#EXTINF")) {
        return parseM3U(directText);
      }
    }
  } catch (e) {
    console.warn("Direct TV fetch failed, falling back to server proxy:", e.message);
  }
  const text = await fetchText(proxyEndpoint);
  return parseM3U(text);
}

function renderCategories() {
  const container = $("#categories");
  if (!container) return;
container.innerHTML = "";
const categories = [
    { id: "__all", name: "All Channels", count: allChannels.length },
    { id: "__favorites", name: "? Favorites", count: allChannels.filter(c => favorites.has(getChannelKey(c))).length }
  ];
const groups = [...new Set(allChannels.map(channel => channel.group || "Other"))]
    .sort((a, b) => a.localeCompare(b));
groups.forEach(group => {
    categories.push({
      id: group,
      name: group,
      count: allChannels.filter(channel => (channel.group || "Other") === group).length
    });
  });
categories.forEach(category => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "category-button";
if (activeCategory === category.id) {
      button.classList.add("active");
    }
const label = document.createElement("span");
    label.textContent = category.name;
const count = document.createElement("small");
    count.textContent = category.count;
button.append(label, count);
button.addEventListener("click", () => {
      activeCategory = category.id;
      renderCategories();
      renderChannels();
    });
container.appendChild(button);
  });
}

function renderChannels() {
  const container = $("#items");
  if (!container) return;
container.innerHTML = "";
const search = ($("#search")?.value || "").trim().toLowerCase();
let filtered = allChannels.filter(channel => {
    if (activeCategory === "__favorites") return favorites.has(getChannelKey(channel));
    if (activeCategory === "__all") return true;
    return (channel.group || "Other") === activeCategory;
  });
if (search) {
    filtered = filtered.filter(channel => channel.name.toLowerCase().includes(search));
  }
if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "empty-list";
    empty.textContent = "No channels found.";
    container.appendChild(empty);
    return;
  }
filtered.forEach(channel => {
    const row = document.createElement("div");
    row.className = "channel-row";
const button = document.createElement("button");
    button.type = "button";
    button.className = "item";
if (currentChannel && currentChannel.url === channel.url) {
      button.classList.add("selected");
    }
if (channel.logo) {
      const logo = document.createElement("img");
      logo.className = "channel-logo";
      logo.src = channel.logo;
      logo.alt = "";
      logo.onerror = () => { logo.style.display = "none"; };
      button.appendChild(logo);
    }
const name = document.createElement("span");
    name.className = "channel-name";
    name.textContent = channel.name;
    button.appendChild(name);
button.addEventListener("click", () => {
      playChannel(channel);
      renderChannels();
    });
const favorite = document.createElement("button");
    favorite.type = "button";
    favorite.className = "favorite-button";
    favorite.textContent = favorites.has(getChannelKey(channel)) ? "Ã¢Ëœâ€¦" : "Ã¢Ëœâ€ ";
    favorite.title = "Add to favorites";
favorite.addEventListener("click", () => {
      const key = getChannelKey(channel);
      if (favorites.has(key)) favorites.delete(key);
      else favorites.add(key);
saveFavorites();
      renderCategories();
      renderChannels();
    });
row.append(button, favorite);
    container.appendChild(row);
  });
}

function playChannel(channel) {
  if (!channel || !channel.url) return;
const video = $("#player");
  if (!video) return;
currentChannel = channel;
video.onerror = () => {
    const error = video.error;
    console.error("Video error:", error);
    if (typeof showSmartPlayerButtons === "function" && /Android/i.test(navigator.userAgent)) {
      showSmartPlayerButtons("Hape me player të jashtëm (" + channel.name + "):", channel);
    } else {
      showMessage("This stream could not be played. Error: " + (error ? error.code : "unknown"));
    }
  };
video.onwaiting = () => showMessage("Buffering: " + channel.name);
  video.onstalled = () => {}; video.ontimeupdate = () => hideMessage();
  video.onplaying = () => hideMessage();
setText("#current-channel", channel.name);
  showMessage("Loading: " + channel.name);
  const uaStr = navigator.userAgent || '';
  const isIOSDevice = /iPad|iPhone|iPod/.test(uaStr) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOSDevice && typeof showSmartPlayerButtons === "function") {
    const vlcHref = showSmartPlayerButtons(channel.name, channel);
    if (vlcHref) window.location.href = vlcHref;
    renderChannels();
    return;
  }
  const finalPlayUrl = (window.location.protocol === 'https:' && /^http:\/\//i.test(channel.url))
    ? '/api/stream-pipe?url=' + encodeURIComponent(channel.url)
    : channel.url;
  video.src = finalPlayUrl;
  video.load();
const result = video.play();
  if (result && typeof result.then === "function") {
    result.catch(error => {
      console.error("Playback error:", error);
      if (currentChannel === channel) {
        showMessage("Press OK or Play to start the channel.");
      }
    });
  }
renderChannels();
}

function setupSearch() {
  $("#search")?.addEventListener("input", renderChannels);
}

function setupRemoteControl() {
  document.addEventListener("keydown", event => {
    const code = event.keyCode || event.which;
    const target = document.activeElement;
if (target && target.id === "search") return;
const categories = [...document.querySelectorAll(".category-button")];
    const channels = [...document.querySelectorAll(".item")];
    const video = $("#player");
function focusElement(element) {
      if (!element) return;
      element.focus();
      element.scrollIntoView({ block: "nearest" });
    }
const categoryIndex = categories.indexOf(target);
    const channelIndex = channels.indexOf(target);

if (code === 38 || code === 40) {
let list;
if (categoryIndex >= 0) list = categories;
else if (channelIndex >= 0 || target === video) list = channels;
else list = categories;
let index = list.indexOf(target);
if (index < 0) index = code === 40 ? 0 : list.length - 1;
else index += code === 40 ? 1 : -1;
if (list[index]) focusElement(list[index]);
event.preventDefault();
return;
}
if (code === 39) {
if (categoryIndex >= 0 && channels.length) {
focusElement(channels[0]);
event.preventDefault();
return;
}
if (channelIndex >= 0 && video) {
focusElement(video);
event.preventDefault();
return;
}
}
if (code === 37) {
if (channelIndex >= 0 && categories.length) {
const active = categories.find(button => button.classList.contains("active"));
focusElement(active || categories[0]);
event.preventDefault();
return;
}
if (target === video && channels.length) {
const selected = channels.find(button => button.classList.contains("selected"));
focusElement(selected || channels[0]);
event.preventDefault();
return;
}
}
if (code === 13) {
if (categoryIndex >= 0) {
target.click();
setTimeout(() => focusElement(document.querySelector(".item")), 50);
event.preventDefault();
return;
}
if (channelIndex >= 0) {
target.click();
setTimeout(() => focusElement(document.querySelector(".item.selected")), 50);
event.preventDefault();
}
}
});
}
async function loadConfiguration() {
const response = await fetch(
API_BASE + "/api/device/" + encodeURIComponent(DEVICE_MAC) + "/config",
{ cache: "no-store" }
);
if (!response.ok) {
throw new Error("Server connection failed: HTTP " + response.status);
}
const data = await response.json();
if (!data.active) {
const msg = data.status === "blocked"
? "Device blocked. Contact support with your MAC."
: "Trial expired. Activate your MAC at: " + API_BASE;
showActivationScreen("ACTIVATION REQUIRED", msg);
return;
}
const statusLabel = data.status === "lifetime"
? "LIFETIME"
: (data.status === "trial" ? "TRIAL" : "ACTIVE");
if (!data.config) {
config = null;
currentUpdatedAt = null;
allChannels = [];
showActivationScreen(
statusLabel,
"Upload your playlist using this MAC at: " + API_BASE
);
return;
}
showHome();
setText("#state", statusLabel);
const updatedAt = data.config.updatedAt || "";
if (config && updatedAt === currentUpdatedAt) return;
setText("#state", "LOADING...");
setText("#playlist-info", "Loading playlist...");
const channels = await getChannels(data.config);
config = data.config;
currentUpdatedAt = updatedAt;
allChannels = channels;
if (
activeCategory !== "__all" &&
activeCategory !== "__favorites" &&
!allChannels.some(c => c.group === activeCategory)
) {
activeCategory = "__all";
}
renderCategories();
renderChannels();
setText("#state", statusLabel);
setText(
"#playlist-info",
""
);
}
async function checkServer() {
if (loading) return;
loading = true;
try {
await loadConfiguration();
} catch (error) {
console.error("Nuhi IPTV:", error);
setText("#state", "CONNECTION ERROR");
setText("#playlist-info", error.message);
} finally {
loading = false;
}
}
function init() {
if (window.nuhiIptvStarted) return;
window.nuhiIptvStarted = true;
loadFavorites();
setText("#portal-url", API_BASE);
setText("#paircode", DEVICE_MAC);
setText("#deviceid", "TV MAC Address • Enter this MAC on the portal");
setText("#state", "CONNECTING...");
setupSearch();
setupRemoteControl();
checkServer();
setInterval(checkServer, 300000);
}
if (document.readyState === "loading") {
document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
init();
}

document.addEventListener("keydown", e => { const c = e.keyCode || e.which; if (c === 461 || c === 27 || c === 10009) { const vc = document.querySelector(".video-container"); if (vc && vc.classList.contains("fullscreen-mode")) { vc.classList.remove("fullscreen-mode"); e.preventDefault(); return; } if (confirm("Do you want to exit NIPTV?")) { try { if (window.tizen && tizen.application) { tizen.application.getCurrentApplication().exit(); } else { window.close(); } } catch (err) { window.close(); } } e.preventDefault(); } });

/* === SMART IPTV REMOTE & UX LOGIC === */
let osdTimer = null;
let numBuffer = "";
let numTimer = null;

function ensureSmartUi() {
  if (!document.getElementById("fs-osd")) {
    const osd = document.createElement("div");
    osd.id = "fs-osd";
    osd.className = "hidden";
    osd.innerHTML = `
      <div class="osd-left">
        <div class="osd-num" id="osd-num">1</div>
        <div>
          <div class="osd-title" id="osd-title">Channel</div>
          <div class="osd-group" id="osd-group">LIVE TV</div>
        </div>
      </div>
      <div class="osd-clock" id="osd-clock">00:00</div>
    `;
    document.body.appendChild(osd);
  }

  const playerPanel = document.querySelector(".player-panel");
  if (playerPanel && !document.getElementById("color-hints")) {
    const hints = document.createElement("div");
    hints.id = "color-hints";
    hints.className = "color-hints";
    hints.innerHTML = `
      <span id="color-btn-red" tabindex="0" role="button" title="Favorite" style="cursor:pointer;padding:6px 10px;display:inline-flex;align-items:center;"><i class="hint-dot" style="background:#ef4444"></i></span>
      <span id="color-btn-green" tabindex="0" role="button" title="Reload" style="cursor:pointer;padding:6px 10px;display:inline-flex;align-items:center;"><i class="hint-dot" style="background:#22c55e"></i></span>
      <span id="color-btn-yellow" tabindex="0" role="button" title="Fullscreen" style="cursor:pointer;padding:6px 10px;display:inline-flex;align-items:center;"><i class="hint-dot" style="background:#eab308"></i></span>
      <span id="color-btn-blue" tabindex="0" role="button" title="Info" style="cursor:pointer;padding:6px 10px;display:inline-flex;align-items:center;"><i class="hint-dot" style="background:#3b82f6"></i></span>
      <span style="margin-left:auto;color:#91a1ba"></span>
    `;
    playerPanel.appendChild(hints);

    const fireColorKey = (code) => {
      document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: code, which: code, bubbles: true }));
    };
    const bindColorBtn = (id, code) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fireColorKey(code); };
      el.onkeydown = (e) => {
        if (e.key === "Enter" || e.keyCode === 13 || e.keyCode === 23) {
          e.preventDefault(); e.stopPropagation(); fireColorKey(code);
        }
      };
    };
    bindColorBtn("color-btn-red", 403);
    bindColorBtn("color-btn-green", 404);
    bindColorBtn("color-btn-yellow", 405);
    bindColorBtn("color-btn-blue", 406);
  }
}

function showOsd(channel, indexNum) {
  ensureSmartUi();
  const osd = document.getElementById("fs-osd");
  if (!osd) return;
  const now = new Date();
  const timeStr = now.toTimeString().slice(0, 5);
  document.getElementById("osd-num").textContent = indexNum || "?";
  document.getElementById("osd-title").textContent = channel.name || "Channel";
  document.getElementById("osd-group").textContent = (channel.group || "Live TV");
  document.getElementById("osd-clock").textContent = timeStr;
  osd.classList.remove("hidden");
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => osd.classList.add("hidden"), 4000);
}

function toggleFullscreen() {
  if (window.AndroidPlayer && typeof window.toggleNativeFs === "function") {
    window.toggleNativeFs();
    return;
  }
  const vc = document.querySelector(".video-container");
  if (!vc) return;
  vc.classList.toggle("fullscreen-mode");
  if (vc.classList.contains("fullscreen-mode") && currentChannel) {
    const idx = allChannels.findIndex(c => c.url === currentChannel.url);
    showOsd(currentChannel, idx >= 0 ? idx + 1 : 1);
  }
}

function zapChannel(step) {
  if (!allChannels.length) return;
  let idx = currentChannel ? allChannels.findIndex(c => c.url === currentChannel.url) : -1;
  idx = (idx + step + allChannels.length) % allChannels.length;
  const nextCh = allChannels[idx];
  playChannel(nextCh);
  showOsd(nextCh, idx + 1);
}

// 2x OK mbi te njejtin kanal -> Fullscreen automatik (si Smart IPTV)
const _origPlayChannel = playChannel;
playChannel = function(channel) {
  const isSameChannel = currentChannel && channel && currentChannel.url === channel.url;
  _origPlayChannel(channel);
  const idx = allChannels.findIndex(c => c.url === channel.url);
  if (isSameChannel) {
    toggleFullscreen();
  } else {
    showOsd(channel, idx >= 0 ? idx + 1 : 1);
  }
};

// Shto numrat 1, 2, 3... para emrit te kanalit
const _origRenderChannels = typeof renderChannels === "function" ? renderChannels : null;
if (_origRenderChannels) {
  renderChannels = function() {
    _origRenderChannels();
    ensureSmartUi();
    document.querySelectorAll(".item").forEach(btn => {
      const url = btn.dataset.url;
      const globalIdx = allChannels.findIndex(c => c.url === url);
      if (globalIdx >= 0 && !btn.querySelector(".channel-num")) {
        const numSpan = document.createElement("span");
        numSpan.className = "channel-num";
        numSpan.textContent = (globalIdx + 1) + ".";
        btn.prepend(numSpan);
      }
    });
  };
}

// Butonat e telekomandes: CH+/CH-, Numrat 0-9, Red/Green/Yellow/Blue
document.addEventListener("keydown", e => {
  const code = e.keyCode || e.which;
  const vc = document.querySelector(".video-container");
  const isFs = vc && vc.classList.contains("fullscreen-mode");

  // CH+ (427 / 33) dhe CH- (428 / 34) ose Shigjetat Lart/Poshte ne Fullscreen
  if (code === 427 || code === 33 || (isFs && code === 38)) {
    zapChannel(-1);
    e.preventDefault();
    return;
  }
  if (code === 428 || code === 34 || (isFs && code === 40)) {
    zapChannel(1);
    e.preventDefault();
    return;
  }

  // OK (13) ne Fullscreen shfaq OSD ose kthehet
  if (isFs && code === 13) {
    if (currentChannel) {
      const idx = allChannels.findIndex(c => c.url === currentChannel.url);
      showOsd(currentChannel, idx >= 0 ? idx + 1 : 1);
    }
    e.preventDefault();
    return;
  }

  // Numrat 0-9 (48-57) per te kaluar direkt te numri i kanalit
  if (code >= 48 && code <= 57 && document.activeElement?.id !== "search") {
    numBuffer += String(code - 48);
    showMessage("Channel: " + numBuffer);
    clearTimeout(numTimer);
    numTimer = setTimeout(() => {
      const targetNum = parseInt(numBuffer, 10);
      numBuffer = "";
      hideMessage();
      if (targetNum >= 1 && targetNum <= allChannels.length) {
        const ch = allChannels[targetNum - 1];
        playChannel(ch);
        showOsd(ch, targetNum);
      }
    }, 1200);
    e.preventDefault();
    return;
  }

  // Butoni i Kuq (403): Favorite
  if (code === 403 && currentChannel) {
    if (favorites.has(currentChannel.url)) {
      favorites.delete(currentChannel.url);
      showMessage("Removed from Favorites");
    } else {
      favorites.add(currentChannel.url);
      showMessage("Added to Favorites ?");
    }
    saveFavorites();
    if (typeof renderCategories === "function") renderCategories();
    if (typeof renderChannels === "function") renderChannels();
    setTimeout(hideMessage, 1500);
    e.preventDefault();
    return;
  }

  // Butoni Jeshil (404): Reload Playlist
  if (code === 404) {
    currentUpdatedAt = null;
    showMessage("Reloading playlist...");
    checkServer();
    setTimeout(hideMessage, 1500);
    e.preventDefault();
    return;
  }

  // Butoni i Verdhe (405): Toggle Fullscreen
  if (code === 405) {
    toggleFullscreen();
    e.preventDefault();
    return;
  }

  // Butoni Blu (406): Shfaq MAC Address & Status
  if (code === 406) {
    showMessage("TV MAC: " + DEVICE_MAC + " · Portal: " + API_BASE);
    setTimeout(hideMessage, 5000);
    e.preventDefault();
  }
});

// Klikimi me maus/pointer mbi video -> Fullscreen
document.addEventListener("DOMContentLoaded", () => {
  ensureSmartUi();
  const vc = document.querySelector(".video-container");
  if (vc) {
    vc.addEventListener("dblclick", toggleFullscreen);
  }
});

/* === FAST RENDER FOR LARGE M3U PLAYLISTS (20,000+ CHANNELS) === */
const _prevRender = typeof renderChannels === "function" ? renderChannels : null;
if (_prevRender) {
  renderChannels = function() {
    const container = document.getElementById("items");
    const searchInput = document.getElementById("search");
    if (!container) return;

    const query = (searchInput?.value || "").trim().toLowerCase();
    let list = allChannels;

    if (activeCategory === "__favorites") {
      list = allChannels.filter(c => favorites.has(c.url));
    } else if (activeCategory && activeCategory !== "__all") {
      list = allChannels.filter(c => c.group === activeCategory);
    }

    if (query) {
      list = list.filter(c => (c.name || "").toLowerCase().includes(query));
    }

    const totalFound = list.length;
    const MAX_VISIBLE = 200;
    const visibleList = list.slice(0, MAX_VISIBLE);

    container.innerHTML = "";
    if (!visibleList.length) {
      container.innerHTML = '<div class="empty-list">No channels found.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    visibleList.forEach(channel => {
      const globalIdx = allChannels.indexOf(channel);
      const row = document.createElement("div");
      row.className = "channel-row";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "item" + (currentChannel && currentChannel.url === channel.url ? " selected" : "");
      btn.dataset.url = channel.url;

      const numSpan = document.createElement("span");
      numSpan.className = "channel-num";
      numSpan.textContent = (globalIdx + 1) + ".";
      btn.appendChild(numSpan);

      if (channel.logo) {
        const img = document.createElement("img");
        img.className = "channel-logo";
        img.src = channel.logo;
        img.loading = "lazy";
        img.onerror = () => { img.style.display = "none"; };
        btn.appendChild(img);
      }

      const nameSpan = document.createElement("span");
      nameSpan.className = "channel-name";
      nameSpan.textContent = channel.name || "Channel";
      btn.appendChild(nameSpan);

      btn.addEventListener("click", () => playChannel(channel));

      const favBtn = document.createElement("button");
      favBtn.type = "button";
      favBtn.className = "favorite-button";
      favBtn.textContent = favorites.has(channel.url) ? "?" : "?";
      favBtn.addEventListener("click", () => {
        if (favorites.has(channel.url)) favorites.delete(channel.url);
        else favorites.add(channel.url);
        saveFavorites();
        if (typeof renderCategories === "function") renderCategories();
        renderChannels();
      });

      row.appendChild(btn);
      row.appendChild(favBtn);
      frag.appendChild(row);
    });

    if (totalFound > MAX_VISIBLE) {
      const note = document.createElement("div");
      note.className = "empty-list";
      note.textContent = `Showing first ${MAX_VISIBLE} of ${totalFound} channels. Select a category or use Search.`;
      frag.appendChild(note);
    }

    container.appendChild(frag);
    if (typeof ensureSmartUi === "function") ensureSmartUi();
  };
}

/* === UNIVERSAL TS + HLS ENGINE FOR ANDROID, EMULATOR & SMART TV === */
const _basePlayChannel = playChannel;
playChannel = function(channel) {
  if (!channel || !channel.url) return;
  if (typeof destroyEngines === "function") destroyEngines();

  const isSameChannel = currentChannel && currentChannel.url === channel.url;
  currentChannel = channel;
  setText("#now-playing-title", channel.name); setText("#current-channel", channel.name);
  if (typeof renderChannels === "function") renderChannels();

  const video = document.getElementById("player");
  if (!video) return;

  const rawUrl = channel.url;
  const proxyUrl = API_BASE + "/api/stream?url=" + encodeURIComponent(rawUrl);
  const lower = rawUrl.toLowerCase();
  const isMp4OrMkv = lower.includes(".mp4") || lower.includes(".mkv") || lower.includes(".avi") || lower.includes("/movie/") || lower.includes("/series/");
  const isHls = lower.includes(".m3u8");

  showMessage("Loading " + channel.name + "...");
  video.removeAttribute("src");
  video.load();

  video.onplaying = () => {
    hideMessage();
    if (isSameChannel && typeof toggleFullscreen === "function") toggleFullscreen();
  };

  // 1. Nese eshte .m3u8 (HLS) -> perdor hls.js me proxy fallback
  if (isHls && window.Hls && Hls.isSupported()) {
    const startHls = (targetUrl, isFallback) => {
      const hls = new Hls({ enableWorker: false, lowLatencyMode: false });
      window._activeHls = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (ev, data) => {
        if (data.fatal) {
          hls.destroy();
          if (!isFallback) startHls(proxyUrl, true);
          else showMessage("Stream unavailable (HLS)");
        }
      });
    };
    startHls(rawUrl, false);
    return;
  }

  // 2. Nese eshte .mp4 / .mkv (Filma/Seriale) -> perdor native <video>
  if (isMp4OrMkv) {
    video.onerror = () => {
      if (video.src !== proxyUrl) {
        video.src = proxyUrl;
        video.play().catch(() => {});
      } else {
        showMessage("Video format not supported");
      }
    };
    video.src = rawUrl;
    video.play().catch(() => { video.src = proxyUrl; video.play().catch(() => {}); });
    return;
  }

  // 3. Per te gjitha kanalet Live TV (.ts ose pa prapashtese Xtream) -> perdor mpegts.js direkt!
  if (window.mpegts && mpegts.getFeatureList().mseLivePlayback) {
    const startTs = (targetUrl, isFallback) => {
      const player = mpegts.createPlayer({
        type: "mpegts",
        isLive: true,
        url: targetUrl,
        cors: true
      }, {
        enableWorker: false,
        enableStashBuffer: true,
        stashInitialSize: 128
      });
      window._activeTs = player;
      player.attachMediaElement(video);
      player.load();
      player.play().catch(() => {});
      player.on(mpegts.Events.ERROR, () => {
        try { player.destroy(); } catch {}
        if (!isFallback) {
          showMessage("Connecting via proxy...");
          startTs(proxyUrl, true);
        } else {
          showMessage("Transcoding stream for Android...");
          video.onerror = () => showMessage("Channel offline or codec not supported");
          video.src = API_BASE + "/api/remux?url=" + encodeURIComponent(rawUrl);
          video.play().catch(() => {});
        }
      });
    };
    startTs(rawUrl, false);
    return;
  }

  // Fallback perfundimtar
  _basePlayChannel(channel);
};

/* === ANDROID TV WEBVIEW CORS + BACK + RELOAD FIX === */
(function() {
  window._nativeFs = false;

  window.toggleNativeFs = function(forceState) {
    if (!window.AndroidPlayer) return;
    window._nativeFs = (typeof forceState === "boolean") ? forceState : !window._nativeFs;
    window.AndroidPlayer.setFullscreen(window._nativeFs);
  };

  window.addEventListener("DOMContentLoaded", () => {
    if (!document.getElementById("btn-tv-reload")) {
      const bar = document.createElement("div");
      bar.style.cssText = "position:fixed;top:54px;right:18px;z-index:99999;display:flex;gap:8px;";
      bar.innerHTML = `
        <button id="btn-tv-fs" tabindex="0" style="background:#059669;color:#fff;border:2px solid #34d399;padding:6px 14px;border-radius:6px;font-weight:bold;font-size:14px;cursor:pointer;">&#x26F6; Fullscreen</button>
        <button id="btn-tv-reload" tabindex="0" style="background:#0284c7;color:#fff;border:2px solid #38bdf8;padding:6px 14px;border-radius:6px;font-weight:bold;font-size:14px;cursor:pointer;">&#8635; Reload</button>
        <button id="btn-tv-back" tabindex="0" style="background:#1e293b;color:#fff;border:2px solid #64748b;padding:6px 14px;border-radius:6px;font-weight:bold;font-size:14px;cursor:pointer;">&#8592; Back</button>
      `;
      document.body.appendChild(bar);
      document.getElementById("btn-tv-fs").onclick = () => window.toggleNativeFs(true);
      document.getElementById("btn-tv-reload").onclick = () => {
        if (window.AndroidPlayer) window.AndroidPlayer.stopStream();
        const isTVDevice = /Tizen|Web0S|webOS|SMART-TV|SmartTV|AFT|BRAVIA|NetCast|Roku|Viera|Xbox|PlayStation/i.test(navigator.userAgent || "") || Boolean(window.tizen || window.webOS || window.AndroidPlayer); if (!isTVDevice) return; location.href = location.pathname + "?t=" + Date.now();
      };
      document.getElementById("btn-tv-back").onclick = () => window.toggleNativeFs(false);
    }
  });

  if (window.AndroidPlayer) {
    // Kap Enter / OK (keyCode 13 ose 23) mbi kanalin aktiv per Fullscreen
    window.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.keyCode === 13 || e.keyCode === 23) && currentChannel) {
        const focused = document.activeElement;
        if (focused && focused.dataset && focused.dataset.url === currentChannel.url) {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.toggleNativeFs();
        }
      }
    }, true);

    if (typeof playChannel === "function") {
      playChannel = function(channel) {
        if (!channel || !channel.url) return;
        if (typeof destroyEngines === "function") destroyEngines();

        const isSameChannel = currentChannel && currentChannel.url === channel.url;
        currentChannel = channel;
        setText("#now-playing-title", channel.name); setText("#current-channel", channel.name);
        if (typeof renderChannels === "function") renderChannels();

        if (isSameChannel) {
          window.toggleNativeFs();
          return;
        }

        window._nativeFs = false;
        hideMessage();
        const htmlVid = document.getElementById("player");
        if (htmlVid) { htmlVid.style.opacity = "0"; htmlVid.style.visibility = "hidden"; }
        window.AndroidPlayer.playStream(channel.url, false);
        setTimeout(() => { hideMessage(); if (typeof syncExactNativePlayerBounds === "function") syncExactNativePlayerBounds(); }, 100);
        setTimeout(() => { hideMessage(); if (typeof syncExactNativePlayerBounds === "function") syncExactNativePlayerBounds(); }, 500);
      };
    }
  }
})();







/* === CLEAN TV HEADER, AUTO-RELOAD & FOCUS RESTORE === */
(function() {
  // 1. Hiq butonat lart (Fullscreen, Reload, Back) qe te duket fiks si LG/Samsung
  function removeTopFloatingButtons() {
    document.querySelectorAll("button, a").forEach(el => {
      const txt = (el.textContent || "").trim();
      if (txt === "Fullscreen" || txt.endsWith("Fullscreen") || txt === "Reload" || txt.endsWith("Reload") || txt === "? Back" || txt === "Back") {
        const rect = el.getBoundingClientRect();
        if (rect.top < 140 && rect.width < 220) {
          el.style.display = "none";
        }
      }
    });
  }
  window.addEventListener("DOMContentLoaded", removeTopFloatingButtons);
  setTimeout(removeTopFloatingButtons, 300);
  setTimeout(removeTopFloatingButtons, 1200);

  // 2. Auto-Reload automatik cdo 5 sekonda kur je te ekrani i MAC Address-it
  function isChannelsScreenActive() {
    return (typeof channels !== "undefined" && Array.isArray(channels) && channels.length > 0)
        || (typeof allChannels !== "undefined" && Array.isArray(allChannels) && allChannels.length > 0)
        || (document.body && document.body.innerText.includes("LIVE TELEVISION"));
  }

  function doReloadPlaylist() {
    if (typeof loadPlaylist === "function") {
      loadPlaylist();
    } else if (typeof initApp === "function") {
      initApp();
    } else {
      const isTVDevice = /Tizen|Web0S|webOS|SMART-TV|SmartTV|AFT|BRAVIA|NetCast|Roku|Viera|Xbox|PlayStation/i.test(navigator.userAgent || "") || Boolean(window.tizen || window.webOS || window.AndroidPlayer); if (!isTVDevice) return; location.href = location.pathname + "?t=" + Date.now();
    }
  }

  setInterval(() => {
    if (!isChannelsScreenActive()) {
      doReloadPlaylist();
    }
  }, 5000);

  // 3. Mbaj mend pozicionin e kanalit aktiv kur del nga Fullscreen (LG, Samsung, Android/TCL)
  function focusActiveChannel() {
    if (typeof currentChannel === "undefined" || !currentChannel || !currentChannel.url) return;
    setTimeout(() => {
      const activeEl = document.querySelector(
        `[data-url="${CSS.escape(currentChannel.url)}"], .channel-item.active, .channel-btn.active, #channel-list .active, #channel-list [aria-selected="true"]`
      );
      if (activeEl) {
        activeEl.focus({ preventScroll: false });
        activeEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }, 80);
  }

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) focusActiveChannel();
  });
  document.addEventListener("webkitfullscreenchange", () => {
    if (!document.webkitFullscreenElement) focusActiveChannel();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || e.key === "Backspace" || e.keyCode === 27 || e.keyCode === 8 || e.keyCode === 461 || e.keyCode === 10009) {
      focusActiveChannel();
    }
    if (e.keyCode === 48) {
      e.preventDefault();
      doReloadPlaylist();
    }
  });
})();





/* === SMART AUTO-CENTER NATIVE EXOPLAYER BOUNDS (ALL DEVICES) === */
(function() {
  let lastBoundsKey = "";

  window.syncExactNativePlayerBounds = function(force) {
    if (!window.AndroidPlayer || typeof window.AndroidPlayer.setBounds !== "function") return;
    if (document.fullscreenElement || document.webkitFullscreenElement || window._nativeFs) return;

    const target = document.querySelector(".video-container") || document.getElementById("player");
    if (!target) return;

    const r = target.getBoundingClientRect();
    if (r.width <= 10 || r.height <= 10) return;

    // Llogarit automatikisht raportin real te dritares se WebView-t (punon ne HD, FHD, 4K, Telefon, Tablet, TV)
    const docW = document.documentElement.clientWidth || window.innerWidth || r.width;
    const winW = window.innerWidth || docW;
    const ratio = (docW > 0 && winW > 0) ? (winW / docW) : 1;

    // Lexo trashesine e kornizes (border) qe videoja te mos mbuloje vijat anesore
    const cs = window.getComputedStyle(target);
    const bLeft = parseFloat(cs.borderLeftWidth) || 0;
    const bTop = parseFloat(cs.borderTopWidth) || 0;
    const bRight = parseFloat(cs.borderRightWidth) || 0;
    const bBottom = parseFloat(cs.borderBottomWidth) || 0;

    // Kompensim automatik i viewport-it (per TV TCL / Android Box / Telefon)
    const vvLeft = window.visualViewport ? window.visualViewport.offsetLeft : 0;
    const vvTop = window.visualViewport ? window.visualViewport.offsetTop : 0;

    const x = Math.round((r.left + bLeft + vvLeft) * ratio);
    const y = Math.round((r.top + bTop + vvTop) * ratio);
    const w = Math.max(10, Math.round((r.width - bLeft - bRight) * ratio));
    const h = Math.max(10, Math.round((r.height - bTop - bBottom) * ratio));

    const key = `${x},${y},${w},${h}`;
    if (!force && key === lastBoundsKey) return;
    lastBoundsKey = key;

    try {
      window.AndroidPlayer.setBounds(x, y, w, h);
    } catch (e) {}
  };

  // Rifresko menjehere kur ndryshon madhesia, rrotullohet ekrani, ose ngarkohet lista
  window.addEventListener("DOMContentLoaded", () => {
    [50, 200, 500, 1000, 2000].forEach(ms => setTimeout(() => window.syncExactNativePlayerBounds(true), ms));
  });
  window.addEventListener("resize", () => window.syncExactNativePlayerBounds(true));
  window.addEventListener("orientationchange", () => setTimeout(() => window.syncExactNativePlayerBounds(true), 250));
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => window.syncExactNativePlayerBounds(true));
  }
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => window.syncExactNativePlayerBounds(true));
    const checkTarget = setInterval(() => {
      const el = document.querySelector(".video-container");
      if (el) { ro.observe(el); clearInterval(checkTarget); }
    }, 200);
  }
  setInterval(() => window.syncExactNativePlayerBounds(false), 600);
})();








/* === AUTO-DETECT SMART TV PLATFORM (SAMSUNG TIZEN / LG WEBOS / TCL ANDROID TV) === */
(function() {
  const ua = (navigator.userAgent || "").toLowerCase();
  const isSamsung = typeof window.tizen !== "undefined" || ua.includes("tizen");
  const isLG = typeof window.webOS !== "undefined" || typeof window.PalmSystem !== "undefined" || ua.includes("web0s") || ua.includes("webos");
  const isAndroid = Boolean(window.AndroidPlayer) || ua.includes("android");

  window.NIPTV_PLATFORM = isSamsung ? "samsung" : (isLG ? "lg" : (isAndroid ? "android" : "web"));
  document.documentElement.setAttribute("data-tv-platform", window.NIPTV_PLATFORM);

  // 1. Samsung Tizen: regjistro automatikisht butonat e telekomandes (ngjyrat, CH+/-, Back)
  if (isSamsung && window.tizen && window.tizen.tvinputdevice) {
    const samsungKeys = [
      "ColorF0Red", "ColorF1Green", "ColorF2Yellow", "ColorF3Blue",
      "ChannelUp", "ChannelDown", "MediaPlayPause", "MediaPlay", "MediaPause", "MediaStop",
      "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"
    ];
    samsungKeys.forEach(k => {
      try { window.tizen.tvinputdevice.registerKey(k); } catch (e) {}
    });
  }

  // 2. Njoftim i shkurter i pajisjes se zbuluar dhe lidhje universale e telekomandes
  window.addEventListener("keydown", (e) => {
    const code = e.keyCode || e.which;
    const key = e.key || "";

    // Kontrollo nese u shtyp ndonje prej 4 ngjyrave ne cilindo TV (Samsung, LG, TCL, Sony, Philips)
    if (code === 403 || code === 183 || key === "ColorF0Red" || key === "Red") {
      if (currentChannel && !e._niptvHandled) {
        e._niptvHandled = true;
      }
    }
    // Butoni Back ne Samsung (10009), LG (461) dhe Android (4 / 27)
    if (code === 10009 || code === 461) {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (err) {}
        e.preventDefault();
      }
    }
  }, false);
})();


// === iOS / iPadOS Web App Optimization ===
(function() {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return;

  document.addEventListener('DOMContentLoaded', () => {
    const v = document.getElementById('videoPlayer') || document.querySelector('video');
    if (v) {
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
    }
  });
})();

function showSmartPlayerButtons(titleText, channel) {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);

  const tsUrl = channel.url
    .replace(/extension=m3u8/gi, 'extension=ts')
    .replace(/\.m3u8(\?|$)/gi, '.ts$1');

  const vlcUrl = isIOS
    ? 'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(tsUrl)
    : 'vlc://' + tsUrl.replace(/^https?:\/\//i, '');

  const androidIntentUrl = 'intent://' + tsUrl.replace(/^https?:\/\//i, '') +
    '#Intent;scheme=' + (tsUrl.startsWith('https') ? 'https' : 'http') +
    ';type=video/*;S.title=' + encodeURIComponent(channel.name) + ';end';

  const msgEl = document.querySelector('#message, .message, [id*="message"]');
  if (msgEl) {
    msgEl.style.display = 'block';
    let btns = `<a href="${vlcUrl}" style="display:inline-block; background:#ff8800; color:#fff; font-weight:bold; padding:12px 20px; border-radius:8px; text-decoration:none; margin:5px; font-size:15px;">? Hap me VLC</a>`;
    if (isAndroid) {
      btns += `<a href="${androidIntentUrl}" style="display:inline-block; background:#00a8ff; color:#fff; font-weight:bold; padding:12px 20px; border-radius:8px; text-decoration:none; margin:5px; font-size:15px;">? ExoPlayer / MX / Tjetër</a>`;
    }
    msgEl.innerHTML = `<div style="text-align:center; padding:12px;"><div style="margin-bottom:8px; font-size:15px;">${titleText}</div><div>${btns}</div></div>`;
  }
  return vlcUrl;
}

/* === MOBILE SEPARATE VIEW (GROUPS TOGGLE) === */
(function() {
  const ua = navigator.userAgent || "";
  const isTV = /Tizen|Web0S|webOS|SMART-TV|SmartTV|AFT|BRAVIA|NetCast|Roku|Viera|Xbox|PlayStation/i.test(ua);
  const isPhone = !isTV && (
    /iPhone|iPod|CriOS|FxiOS/i.test(ua) ||
    (/Android/i.test(ua) && /Mobile/i.test(ua)) ||
    (window.innerWidth <= 900 && navigator.maxTouchPoints > 1)
  );

  if (!isPhone) return;

  function toggleMobileGroups() {
    document.body.classList.toggle("show-groups");
  }

  function showMobileMacAddress() {
    const mac = (typeof DEVICE_MAC !== "undefined" ? DEVICE_MAC : (document.getElementById("paircode")?.textContent || ""));
    const portal = (typeof API_BASE !== "undefined" ? API_BASE : window.location.origin);
    if (typeof showMessage === "function") {
      showMessage("MAC: " + mac + "  |  " + portal);
      clearTimeout(window._macToastTimer);
      window._macToastTimer = setTimeout(() => {
        if (typeof hideMessage === "function") hideMessage();
      }, 6000);
    } else {
      alert("MAC Address: " + mac);
    }
  }

  function initMobileColorActions() {
    document.body.classList.add("mobile-view");

    // Hiq butonin e vjeter blu te CHANNELS nese ekziston
    const oldTopBtn = document.getElementById("btn-toggle-groups");
    if (oldTopBtn) oldTopBtn.remove();

    // Lidh butonin e kuq (dhe blu) per te hapur/mbyllur Grupet
    const redBtn = document.getElementById("color-btn-red");
    if (redBtn && !redBtn._mobileGroupsBound) {
      redBtn.title = "Groups / Categories";
      redBtn.onclick = function(e) {
        e.preventDefault();
        e.stopPropagation();
        toggleMobileGroups();
      };
      redBtn._mobileGroupsBound = true;
    }

    const blueBtn = document.getElementById("color-btn-blue");
    if (blueBtn && !blueBtn._mobileGroupsBound) {
      blueBtn.title = "Groups / Categories";
      blueBtn.onclick = function(e) {
        e.preventDefault();
        e.stopPropagation();
        toggleMobileGroups();
      };
      blueBtn._mobileGroupsBound = true;
    }

    // Lidh butonin e verdhe per te shfaqur MAC Address
    const yellowBtn = document.getElementById("color-btn-yellow");
    if (yellowBtn && !yellowBtn._mobileMacBound) {
      yellowBtn.title = "MAC Address";
      yellowBtn.onclick = function(e) {
        e.preventDefault();
        e.stopPropagation();
        showMobileMacAddress();
      };
      yellowBtn._mobileMacBound = true;
    }

    // Kur zgjidhet nje grup, mbylle automatikisht panelin e grupeve
    const catContainer = document.getElementById("categories");
    if (catContainer && !catContainer._mobileBound) {
      catContainer.addEventListener("click", function(e) {
        if (e.target.closest("button, .category-item, div")) {
          setTimeout(() => {
            document.body.classList.remove("show-groups");
          }, 80);
        }
      });
      catContainer._mobileBound = true;
    }
  }

  window.addEventListener("DOMContentLoaded", initMobileColorActions);
  setInterval(initMobileColorActions, 800);
})();

