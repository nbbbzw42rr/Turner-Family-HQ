// Settings section. Add future options (themes and so on) inside #settings-body.
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style>
  #settings-open{display:block;margin:16px auto;padding:12px 22px;border-radius:999px;font-weight:800;background:#e8eef2;color:#183b52}
  #settings{position:fixed;inset:0;z-index:30;background:#000a;display:grid;place-items:center;padding:16px}
  #settings[hidden],#a2hs[hidden]{display:none}
  #settings-body{background:#fff;color:#183b52;border-radius:22px;padding:22px;width:100%;max-width:380px;max-height:85vh;overflow:auto;line-height:1.6}
  #settings-body button{width:100%;padding:14px;margin-top:10px;border-radius:12px;font-weight:800}</style>`);
  document.body.insertAdjacentHTML("beforeend", `<button type="button" id="settings-open">⚙️ Settings</button>
  <div id="settings" hidden role="dialog" aria-modal="true" aria-label="Settings"><div id="settings-body">
    <h2>⚙️ Settings</h2>
    <button type="button" id="a2hs-open">📲 Add to Home Screen</button>
    <div id="a2hs" hidden>
      <h3>iPhone or iPad</h3>
      <ol><li>Open this page in <b>Safari</b> (not a private tab).</li><li>Tap the <b>Share</b> button (square with an arrow). You may need to tap <b>⋯</b> first.</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Leave <b>Open as Web App</b> on if you see it, then tap <b>Add</b>.</li></ol>
      <h3>Android</h3>
      <ol><li>Open this page in <b>Chrome</b>.</li><li>Tap the <b>⋮</b> menu, top right.</li><li>Tap <b>Add to Home screen</b> or <b>Install app</b>.</li><li>Tap <b>Install</b> or <b>Add</b>.</li></ol>
      <p>Then open the app from its new icon and log in.</p>
    </div>
    <h3>🔔 Notifications</h3>
    <div id="n-box"><button type="button" id="n-on">Turn on for this phone</button>
      <p><label><input type="checkbox" id="n-messages"> Messages</label><br><label><input type="checkbox" id="n-posts"> Posts, comments and reactions</label><br><label><input type="checkbox" id="n-chores"> Chores</label><br><label><input type="checkbox" id="n-calls"> Calls</label></p>
      <button type="button" id="n-off">Turn all off</button></div>
    <p id="n-msg" role="status"></p>
    <p><small>Emergency SOS alerts are separate and are not changed here.</small></p>
    <button type="button" id="settings-close">Close</button>
  </div></div>`);
  const $$ = id => document.getElementById(id);
  // ---- Notifications ----
  const kinds = ["messages", "posts", "chores", "calls"];
  const auth = () => sessionStorage.getItem("hq-token") || localStorage.getItem("hq-token");
  const call = async (route, data) => {
    const r = await fetch("/api/notify/" + route, { method: "POST", headers: { Authorization: "Bearer " + auth() }, body: JSON.stringify(data || {}) });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    return d;
  };
  const supported = () => "serviceWorker" in navigator && "PushManager" in window;
  const current = async () => (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) || null;
  const note = t => $$("n-msg").textContent = t;
  const tick = v => kinds.forEach(k => $$("n-" + k).checked = !!v[k]);
  async function save() {
    const sub = await current();
    if (!sub) return note("Tap Turn on for this phone first.");
    const choice = Object.fromEntries(kinds.map(k => [k, $$("n-" + k).checked]));
    await call("set", { ...sub.toJSON(), ...choice });
    note(kinds.some(k => choice[k]) ? "Saved. Notifications are on." : "Notifications are off.");
  }
  async function load() {
    $$("n-box").hidden = !auth();
    tick({}); note(auth() ? "" : "Log in to choose your notifications.");
    if (!auth()) return;
    if (!supported()) return note("Not available here. On iPhone, add to Home Screen and open from the icon.");
    const sub = await current();
    if (sub) tick(await call("get", { endpoint: sub.endpoint }));
  }
  const safely = fn => () => fn().catch(e => note(e.message));
  $$("n-on").onclick = safely(async () => {
    if (!supported()) return note("Not available here. On iPhone, add to Home Screen and open from the icon.");
    if (await Notification.requestPermission() !== "granted") return note("Blocked. Allow notifications in your phone's settings.");
    await navigator.serviceWorker.register("sw.js");
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await call("key");
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    if (!await reg.pushManager.getSubscription()) await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    tick({ messages: 1, posts: 1, chores: 1, calls: 1 });
    await save();
  });
  $$("n-off").onclick = safely(async () => { tick({}); await save(); });
  kinds.forEach(k => $$("n-" + k).onchange = safely(save));
  // Logging out stops these notifications on this phone.
  const sosLogout = window.sosOnLogout;
  window.sosOnLogout = async () => {
    try { if (await current()) { tick({}); await save(); } } catch {}
    await sosLogout?.();
  };
  $$("settings-open").onclick = () => { $$("settings").hidden = false; safely(load)(); };
  $$("settings-close").onclick = () => $$("settings").hidden = true;
  $$("a2hs-open").onclick = () => $$("a2hs").hidden = !$$("a2hs").hidden;
})();
