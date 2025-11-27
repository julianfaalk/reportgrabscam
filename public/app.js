const apiBase = "/api";
let autocomplete;
let selectedPlace = null;
let plates = [];

document.addEventListener("DOMContentLoaded", () => {
  initFormDefaults();
  bindForm();
  bindFilters();
  bindRefresh();
  fetchReports();
  loadGooglePlaces();
});

function initFormDefaults() {
  const reportedAt = document.getElementById("reported-at");
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  reportedAt.value = now.toISOString().slice(0, 16);
}

function bindForm() {
  const form = document.getElementById("report-form");
  document.getElementById("location").addEventListener("input", () => {
    selectedPlace = null;
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setStatus("form-status", "Saving…");

    const licensePlate = document.getElementById("license-plate").value.trim().toUpperCase();
    const reportedAt = document.getElementById("reported-at").value;
    const locationInput = document.getElementById("location").value.trim();

    if (!licensePlate) {
      setStatus("form-status", "License plate is required.");
      return;
    }

    const body = {
      license_plate: licensePlate,
      reported_at: reportedAt,
      place_description: locationInput || null,
    };

    if (selectedPlace) {
      body.place_id = selectedPlace.place_id;
      body.place_description = selectedPlace.description || locationInput;
      body.latitude = selectedPlace.lat;
      body.longitude = selectedPlace.lng;
    }

    try {
      const res = await fetch(`${apiBase}/reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || "Failed to save");
      }

      setStatus("form-status", "Report added. Thank you!");
      form.reset();
      selectedPlace = null;
      initFormDefaults();
      fetchReports();
    } catch (err) {
      console.error(err);
      setStatus("form-status", `Error: ${err.message}`);
    }
  });
}

function bindFilters() {
  ["filter-plate", "filter-location", "filter-time"].forEach((id) => {
    document.getElementById(id).addEventListener("input", renderTable);
  });
}

function bindRefresh() {
  document.getElementById("refresh").addEventListener("click", fetchReports);
}

async function fetchReports() {
  setStatus("form-status", "");
  try {
    const res = await fetch(`${apiBase}/reports`);
    if (!res.ok) throw new Error("Failed to load reports");
    plates = await res.json();
    renderTable();
  } catch (err) {
    console.error(err);
    setStatus("form-status", `Error loading table: ${err.message}`);
  }
}

function renderTable() {
  const tbody = document.getElementById("table-body");
  tbody.innerHTML = "";

  const plateFilter = document.getElementById("filter-plate").value.trim().toLowerCase();
  const locationFilter = document.getElementById("filter-location").value.trim().toLowerCase();
  const timeFilter = document.getElementById("filter-time").value.trim().toLowerCase();

  const filtered = plates
    .filter((row) => {
      const plateText = (row.license_plate || "").toLowerCase();
      const locText = (row.last_place_description || "").toLowerCase();
      const timeText = (row.last_reported_at || "").toLowerCase();
      return (
        plateText.includes(plateFilter) &&
        locText.includes(locationFilter) &&
        timeText.includes(timeFilter)
      );
    })
    .sort((a, b) => {
      if (b.report_count !== a.report_count) return b.report_count - a.report_count;
      return new Date(b.last_reported_at || 0) - new Date(a.last_reported_at || 0);
    });

  if (!filtered.length) {
    const row = document.createElement("tr");
    row.innerHTML = `<td class="empty" colspan="5">No reports match your filters</td>`;
    tbody.appendChild(row);
    return;
  }

  filtered.forEach((row, idx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td>${escapeHtml(row.license_plate)}</td>
      <td>${row.report_count}</td>
      <td>${escapeHtml(row.last_place_description || "—")}</td>
      <td>${formatDate(row.last_reported_at)}</td>
    `;
    tbody.appendChild(tr);
  });
}

function formatDate(value) {
  if (!value) return "—";
  try {
    const date = new Date(value);
    return date.toLocaleString();
  } catch {
    return value;
  }
}

function setStatus(id, message) {
  const el = document.getElementById(id);
  if (el) el.textContent = message;
}

function escapeHtml(str) {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function loadGooglePlaces() {
  const hint = document.getElementById("places-hint");
  if (!window.CONFIG || !CONFIG.googleMapsApiKey || CONFIG.googleMapsApiKey.includes("YOUR_GOOGLE")) {
    hint.textContent = "Add your Google Places API key in public/config.js to enable autocomplete.";
    return;
  }

  const existing = document.querySelector('script[data-google="places"]');
  if (existing) return;

  const script = document.createElement("script");
  script.src = `https://maps.googleapis.com/maps/api/js?key=${CONFIG.googleMapsApiKey}&libraries=places&callback=onGoogleMapsReady`;
  script.async = true;
  script.defer = true;
  script.dataset.google = "places";
  script.onerror = () => {
    hint.textContent = "Failed to load Google Places.";
  };
  script.onload = () => {
    if (!(window.google && google.maps && google.maps.places)) {
      hint.textContent = "Google Places loaded but not available. Check API key restrictions.";
      console.warn("Google Places not available after load");
      return;
    }
    // onGoogleMapsReady will also run; this ensures we initialize even if callback is blocked.
    initAutocomplete();
  };
  window.onGoogleMapsReady = () => {
    initAutocomplete();
  };
  document.head.appendChild(script);
}

function initAutocomplete() {
  const input = document.getElementById("location");
  if (!google || !google.maps || !google.maps.places) {
    const hint = document.getElementById("places-hint");
    hint.textContent = "Google Places is unavailable (check API key/billing).";
    console.warn("Google Places objects missing");
    return;
  }

  autocomplete = new google.maps.places.Autocomplete(input);
  document.getElementById("places-hint").textContent = "Start typing to see suggestions.";

  autocomplete.addListener("place_changed", () => {
    const place = autocomplete.getPlace();
    if (!place || !place.place_id || !place.geometry) {
      selectedPlace = null;
      return;
    }
    const description =
      place.formatted_address || place.name || (place.description ? place.description : input.value);
    selectedPlace = {
      place_id: place.place_id,
      description,
      lat: place.geometry.location.lat(),
      lng: place.geometry.location.lng(),
    };
  });
}
