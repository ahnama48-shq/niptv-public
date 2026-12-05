const API_BASE = "";
let selectedMode = "m3u";

const $ = selector => document.querySelector(selector);

const form = $("#playlist-form");
const saveButton = $("#save");
const deleteButton = $("#delete-btn");
const saveMessage = $("#savemsg");
const macInput = $("#mac");

function showMessage(message, type = "") {
  saveMessage.textContent = message;
  saveMessage.className = "msg " + type;
}

macInput.addEventListener("input", () => {
  const raw = macInput.value.replace(/[^0-9a-fA-F]/g, "").toUpperCase().slice(0, 12);
  const parts = raw.match(/.{1,2}/g);
  macInput.value = parts ? parts.join(":") : "";
  localStorage.setItem("nuhi_last_mac", macInput.value);
});

const savedMac = localStorage.getItem("nuhi_last_mac");
if (savedMac) macInput.value = savedMac;

function selectMode(mode) {
  selectedMode = mode;

  document.querySelectorAll("[data-mode]").forEach(button => {
    button.classList.toggle("active", button.dataset.mode === mode);
  });

  $("#m3u").classList.toggle("hidden", mode !== "m3u");
  $("#xtream").classList.toggle("hidden", mode !== "xtream");
  $("#file").classList.toggle("hidden", mode !== "file");

  $("#m3uurl").required = mode === "m3u";
  showMessage("Ready to save playlist.");
}

document.querySelectorAll("[data-mode]").forEach(button => {
  button.addEventListener("click", () => selectMode(button.dataset.mode));
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  const mac = macInput.value.trim();

  if (mac.length !== 17) {
    showMessage("Please enter a valid 12-character MAC Address.", "error");
    return;
  }

  saveButton.disabled = true;
  showMessage("Saving playlist...");

  try {
    let response;

    if (selectedMode === "file") {
      const file = $("#playlistfile").files[0];
      if (!file) throw new Error("Please select an M3U file.");

      const fd = new FormData();
      fd.append("mac", mac);
      fd.append("label", $("#filename").value || file.name);
      fd.append("playlist", file);

      response = await fetch(API_BASE + "/api/portal/playlist/upload", {
        method: "POST",
        body: fd
      });
    } else {
      const payload = { mac, mode: selectedMode };

      if (selectedMode === "m3u") {
        payload.label = $("#m3uname").value || "My Playlist";
        payload.url = $("#m3uurl").value.trim();
      } else {
        payload.label = $("#xname").value || "My Subscription";
        payload.server = $("#server").value.trim();
        payload.username = $("#username").value.trim();
        payload.password = $("#password").value.trim();
      }

      response = await fetch(API_BASE + "/api/portal/playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    }

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save playlist.");

    showMessage("Playlist saved for MAC " + mac + "! Your TV will update automatically.", "ok");
  } catch (error) {
    showMessage(error.message, "error");
  } finally {
    saveButton.disabled = false;
  }
});

deleteButton.addEventListener("click", async () => {
  const mac = macInput.value.trim();
  if (mac.length !== 17) {
    showMessage("Enter your MAC Address first.", "error");
    return;
  }

  if (!confirm("Delete saved playlist for MAC " + mac + "?")) return;

  deleteButton.disabled = true;
  try {
    const response = await fetch(API_BASE + "/api/portal/playlist/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mac })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Delete failed");
    showMessage("Playlist deleted for MAC " + mac + ".", "ok");
  } catch (error) {
    showMessage(error.message, "error");
  } finally {
    deleteButton.disabled = false;
  }
});
