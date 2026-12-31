const $ = s => document.querySelector(s);
const token = sessionStorage.getItem("hq-token") || localStorage.getItem("hq-token");
if (!token) location.href = "./";
let room = new URLSearchParams(location.search).get("room"), stream, ice, after = 0, timer, connected = false;
const peers = {};
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const show = (s, on = true) => $(s).classList.toggle("hidden", !on);
const say = t => $("#status").textContent = t;
async function api(route, data) {
  const r = await fetch("/api/call/" + route, { method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(data || {}) });
  const d = await r.json();
  if (!r.ok) throw Error(d.error);
  return d;
}
function tile(id, name, media, mine) {
  let box = document.getElementById("t-" + id);
  if (!box) {
    $("#videos").insertAdjacentHTML("beforeend", `<div id="t-${id}"><video autoplay playsinline></video>${esc(name)}</div>`);
    box = document.getElementById("t-" + id);
  }
  const v = box.querySelector("video");
  v.muted = !!mine; v.srcObject = media;
}
async function media(video) {
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: video && { facingMode: "user", width: { ideal: 1280 } } });
  ice = (await api("ice")).iceServers.map(s => ({ ...s, urls: [s.urls].flat().filter(u => !u.includes(":53")) }));
  tile("me", "You", stream, true);
  show("#cam", video); show("#bar"); show("#pick", false); show("#join", false);
}
function peer(p) {
  const pc = new RTCPeerConnection({ iceServers: ice });
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  pc.ontrack = e => { tile(p.id, p.name, e.streams[0]); connected = true; };
  return peers[p.id] = pc;
}
// Wait for the network routes, then send one complete message.
async function send(pc, to) {
  await new Promise(done => {
    if (pc.iceGatheringState === "complete") return done();
    pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && done());
    setTimeout(done, 3000);
  });
  await api("signal", { room, to, data: pc.localDescription });
}
function drop(id) { peers[id]?.close(); delete peers[id]; document.getElementById("t-" + id)?.remove(); }
async function hang(message) {
  clearTimeout(timer); timer = null;
  stream?.getTracks().forEach(t => t.stop());
  Object.keys(peers).forEach(drop); $("#videos").innerHTML = ""; show("#bar", false);
  say(message);
  await api("leave", { room }).catch(() => {});
  room = null;
}
async function tick() {
  try {
    const d = await api("poll", { room, after });
    if (!room) return;
    const others = d.people.filter(p => p.id !== d.me);
    for (const s of d.signals) {
      after = s.seq;
      const p = others.find(x => x.id === s.sender), desc = JSON.parse(s.data);
      if (desc.type === "offer") {
        drop(p.id); const pc = peer(p);
        await pc.setRemoteDescription(desc); await pc.setLocalDescription(); await send(pc, p.id);
      } else if (peers[p.id]?.signalingState === "have-local-offer") await peers[p.id].setRemoteDescription(desc);
    }
    for (const p of others) {
      if (p.state === "left") drop(p.id);
      // Only one side of each pair makes the offer.
      else if (p.state === "in" && !peers[p.id] && d.me > p.id) { const pc = peer(p); await pc.setLocalDescription(); await send(pc, p.id); }
    }
    const here = others.filter(p => p.state === "in").length;
    say(here ? `In call with ${here}` : "Ringing…");
    if (!here && others.every(p => p.state === "left")) return hang("Call ended.");
    if (!here && !connected && d.age > 60000) return hang("No answer.");
  } catch (e) { say(e.message); }
  if (room) timer = setTimeout(tick, 2000);
}
async function start(video) {
  const members = [...document.querySelectorAll("#people input:checked")].map(x => x.value);
  if (!members.length || members.length > 3) return say("Pick 1 to 3 people.");
  try { await media(video); room = (await api("start", { members, video })).room; tick(); }
  catch (e) { stream?.getTracks().forEach(t => t.stop()); say("Couldn't start the call: " + e.message); }
}
$("#audio").onclick = () => start(false);
$("#video").onclick = () => start(true);
$("#join").onclick = async () => {
  try { const d = await api("poll", { room }); await media(d.video); tick(); }
  catch (e) { say("Couldn't join: " + e.message); }
};
$("#mute").onclick = e => { const t = stream.getAudioTracks()[0]; t.enabled = !t.enabled; e.target.textContent = t.enabled ? "Mute" : "Unmute"; };
$("#cam").onclick = e => { const t = stream.getVideoTracks()[0]; t.enabled = !t.enabled; e.target.textContent = t.enabled ? "Camera off" : "Camera on"; };
$("#hang").onclick = () => hang("Call ended.");
window.addEventListener("pagehide", () => { if (room && stream) fetch("/api/call/leave", { method: "POST", keepalive: true, headers: { Authorization: "Bearer " + token }, body: JSON.stringify({ room }) }); });
if (room) show("#join");
else { show("#pick"); api("people").then(d => $("#people").innerHTML = d.people.map(p => `<label><input type="checkbox" value="${p.id}" style="width:auto"> ${esc(p.name)}</label>`).join("")).catch(e => say(e.message)); }
