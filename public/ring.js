// Rings while the app is open.
(() => {
  let audio, beep, current;
  const token = () => sessionStorage.getItem("hq-token") || localStorage.getItem("hq-token");
  document.addEventListener("pointerdown", () => { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); });
  document.body.insertAdjacentHTML("beforeend", `<div id="ring" class="sos-overlay hidden" role="alertdialog"><div><h2 id="ring-who"></h2><button id="ring-yes" class="primary">Answer</button><button id="ring-no" class="quiet">Decline</button></div></div>
  <a href="call.html" id="call-link" class="sos-link" style="display:block;width:max-content;margin:12px auto">📞 Call family</a>`);
  const el = id => document.getElementById(id);
  const post = (route, data) => fetch("/api/call/" + route, { method: "POST", headers: { Authorization: "Bearer " + token() }, body: JSON.stringify(data || {}) }).then(r => r.ok ? r.json() : {});
  const stop = () => { clearInterval(beep); beep = null; el("ring").classList.add("hidden"); };
  el("ring-yes").onclick = () => location.href = "call.html?room=" + current;
  el("ring-no").onclick = () => { stop(); post("leave", { room: current }); };
  async function check() {
    el("call-link").hidden = !token();
    if (document.hidden || !token()) return stop();
    const { call } = await post("incoming").catch(() => ({}));
    if (!call) return stop();
    current = call.id;
    el("ring-who").textContent = `📞 ${call.name} is calling (${call.video ? "video" : "audio"})`;
    el("ring").classList.remove("hidden");
    beep ||= setInterval(() => {
      navigator.vibrate?.(400);
      if (!audio) return;
      const o = audio.createOscillator(); o.frequency.value = 660; o.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.6);
    }, 1200);
  }
  setInterval(check, 5000); check();
})();
