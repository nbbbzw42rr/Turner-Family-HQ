// SOS button (child accounts) and SOS alerts (Dad). Uses request(), API and token from app.js.
(() => {
  const HOLD_MS = 1500;
  let user = null, poll = null, location_ = null, locating = null, alertId = null;

  const read = () => { try { return JSON.parse(localStorage.getItem("hq-sos") || "{}"); } catch { return {}; } };
  const settings = () => ({ dad_phone: "", emergency_number: "999", ...read() });
  const call = (path, data) => request("/api/sos/" + path, data === undefined
    ? { signal: AbortSignal.timeout(15000) }
    : { method: "POST", body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });
  const mapLink = l => `https://www.google.com/maps?q=${l.latitude},${l.longitude}`;

  // ---------- Child ----------
  function findLocation() {
    location_ = null;
    locating = new Promise(resolve => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        p => resolve(location_ = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });
    return locating;
  }

  function backupLinks() {
    const s = settings();
    const text = "SOS! I need help." + (location_ ? " I am here: " + mapLink(location_) : "");
    $("#sos-backup").innerHTML =
      `<a class="sos-link urgent" href="tel:${escapeHtml(s.emergency_number)}">Call ${escapeHtml(s.emergency_number)}</a>` +
      (s.dad_phone ? `<a class="sos-link" href="tel:${escapeHtml(s.dad_phone)}">Call Dad</a>
        <a class="sos-link" href="sms:${escapeHtml(s.dad_phone)}?&body=${encodeURIComponent(text)}">Text Dad</a>` : "");
  }

  const status = (text, bad) => {
    $("#sos-status").textContent = text;
    $("#sos-status").classList.toggle("bad", !!bad);
  };

  async function send() {
    $("#sos-retry").classList.add("hidden");
    status("Sending…");
    const id = alertId;
    const sentLocation = location_;
    try {
      const result = await call("alerts", { id, location: sentLocation });
      backupLinks();
      if (result.notified) status("SOS sent to Dad's phone. Waiting for him to see it.");
      else {
        status("Dad's phone was NOT notified. Call him now.", true);
        $("#sos-retry").classList.remove("hidden");
      }
      if (!sentLocation) locating.then(l => {
        backupLinks();
        if (l) call(`alerts/${id}/location`, l).catch(() => {});
        else status("SOS saved, but your location could not be found. Call Dad and tell him where you are.", true);
      });
      clearInterval(poll);
      poll = setInterval(async () => {
        try {
          if ((await call("alerts/" + id)).seen) { status("Dad has seen your SOS."); clearInterval(poll); }
        } catch {}
      }, 5000);
    } catch {
      backupLinks();
      status("NOT SENT. Call for help now.", true);
      $("#sos-retry").classList.remove("hidden");
    }
  }

  let holdTimer = null;
  function startHold(e) {
    e.preventDefault();
    if (holdTimer) return;
    $("#sos-button").classList.add("holding");
    holdTimer = setTimeout(() => {
      endHold();
      navigator.vibrate?.(200);
      findLocation();
      $("#sos-confirm").classList.remove("hidden");
      $("#sos-no").focus();
    }, HOLD_MS);
  }
  function endHold() {
    clearTimeout(holdTimer);
    holdTimer = null;
    $("#sos-button").classList.remove("holding");
  }

  const button = $("#sos-button");
  button.addEventListener("pointerdown", startHold);
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(type, endHold);
  button.addEventListener("keydown", e => { if (e.key === " " || e.key === "Enter") startHold(e); });
  button.addEventListener("keyup", endHold);
  button.addEventListener("contextmenu", e => e.preventDefault());

  $("#sos-no").onclick = () => $("#sos-confirm").classList.add("hidden");
  $("#sos-yes").onclick = () => {
    $("#sos-confirm").classList.add("hidden");
    alertId = crypto.randomUUID();
    send();
  };
  $("#sos-retry").onclick = send;
  $("#sos-check").onclick = async () => {
    status("Checking location…");
    const l = await findLocation();
    status(l ? "Location is working on this phone." : "Location is blocked or unavailable. Ask Dad to help turn it on.", !l);
  };

  // ---------- Dad ----------
  async function showAlerts() {
    if (user?.role !== "dad") return;
    try {
      const { alerts } = await call("alerts");
      $("#sos-alerts").innerHTML = alerts.map(a => `<div class="sos-alert" role="alert">
        <strong>🆘 SOS from ${escapeHtml(a.display_name)}</strong>
        <span>${new Date(a.created_at * 1000).toLocaleString()}</span>
        ${a.latitude === null ? "<span>Location not received. Call them now.</span>"
          : `<a class="sos-link" target="_blank" rel="noopener" href="${mapLink(a)}">Open map${a.accuracy ? ` (within about ${Math.round(a.accuracy)} m)` : ""}</a>`}
        <button data-seen="${a.id}">I've seen this</button></div>`).join("");
      $("#sos-alerts").querySelectorAll("[data-seen]").forEach(b => b.onclick = async () => {
        await call(`alerts/${b.dataset.seen}/seen`, {});
        showAlerts();
      });
    } catch {}
  }

  const dadMessage = text => $("#sos-dad-message").textContent = text;

  async function currentSubscription() {
    const reg = await navigator.serviceWorker?.getRegistration();
    return reg?.pushManager?.getSubscription() ?? null;
  }

  async function saveSubscription(sub) {
    await call("subscribe", sub.toJSON());
    dadMessage("SOS alerts are ON for this device. Send a test to check.");
  }

  $("#sos-enable").onclick = async () => {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        return dadMessage("Notifications aren't available here. On iPhone, add this site to your Home Screen and open it from there.");
      }
      if (await Notification.requestPermission() !== "granted") {
        return dadMessage("Notifications are blocked. Allow them in your phone's settings.");
      }
      await navigator.serviceWorker.register("sw.js");
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await call("key");
      const bytes = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      await saveSubscription(await reg.pushManager.getSubscription() ||
        await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }));
    } catch (err) { dadMessage("Could not turn on alerts: " + err.message); }
  };

  $("#sos-test").onclick = async () => {
    try {
      const { notified } = await call("test", {});
      dadMessage(notified ? "Test sent. You should get a notification." : "No device received it. Tap Turn on alerts first.");
    } catch (err) { dadMessage(err.message); }
  };

  $("#sos-settings").onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await call("settings", { dadPhone: f.get("dadPhone"), emergencyNumber: f.get("emergencyNumber") });
      dadMessage("Phone numbers saved.");
    } catch (err) { dadMessage(err.message); }
  };

  // ---------- Shared ----------
  window.sosOnLogin = async me => {
    const first = user?.id !== me.id;
    user = me;
    const dad = me.role === "dad";
    $("#sos-child").classList.toggle("hidden", dad);
    $("#sos-dad").classList.toggle("hidden", !dad);
    if (!first) return;
    clearInterval(poll);
    status("");
    $("#sos-backup").innerHTML = "";
    if (!dad) backupLinks();
    try {
      const s = await call("settings");
      localStorage.setItem("hq-sos", JSON.stringify(s));
      $("#sos-settings").dadPhone.value = s.dad_phone;
      $("#sos-settings").emergencyNumber.value = s.emergency_number;
    } catch {}
    if (!dad) return backupLinks();
    showAlerts();
    poll = setInterval(showAlerts, 10000);
    const sub = await currentSubscription();
    if (sub && Notification.permission === "granted") saveSubscription(sub).catch(() => {});
    else dadMessage("SOS alerts are OFF on this device.");
  };

  window.sosOnLogout = async () => {
    try {
      const sub = await currentSubscription();
      if (sub && user?.role === "dad") await call("unsubscribe", { endpoint: sub.endpoint });
    } catch {}
    clearInterval(poll);
    user = null;
    $("#sos-alerts").innerHTML = "";
    $("#sos-confirm").classList.add("hidden");
  };

  navigator.serviceWorker?.addEventListener("message", showAlerts);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) showAlerts(); });
})();
