const $ = s => document.querySelector(s);
const token = localStorage.getItem("hq-token");
if (!token) location.href = "./";
let chat = null, tab = "feed", last = "";
const pics = {};
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
async function api(route, data) {
  const r = await fetch("/api/hub/" + route, { method: data ? "POST" : "GET", headers: { Authorization: "Bearer " + token }, body: data && JSON.stringify(data) });
  if (r.status === 401) location.href = "./";
  if (!r.ok) throw Error((await r.json()).error);
  return route.startsWith("photo") ? r.blob() : r.json();
}
const face = x => x.avatar ? `<img class="face" data-face="${esc(x.avatar)}" alt="">` : "🙂 ";
let posts = [];
function showFaces() {
  document.querySelectorAll("[data-face]").forEach(async img => {
    const key = img.dataset.face;
    pics[key] ||= fetch("/api/photos/" + encodeURIComponent(key), { headers: { Authorization: "Bearer " + token } })
      .then(r => r.blob()).then(b => URL.createObjectURL(b));
    img.src = await pics[key];
  });
}
const picture = i => i.image_key ? `<img class="pic" data-pic="${i.id}" alt="Shared photo">` : "";
function showPics() {
  document.querySelectorAll("[data-pic]").forEach(async img => {
    pics[img.dataset.pic] ||= api("photo?id=" + img.dataset.pic).then(b => URL.createObjectURL(b));
    img.src = await pics[img.dataset.pic];
  });
}
async function draw(force) {
  const data = await api(tab === "feed" ? "feed" : chat ? "messages?chat=" + chat : "chats");
  const key = tab + chat + JSON.stringify(data);
  if (!force && (key === last || document.activeElement.closest("#list, #start"))) return;
  last = key;
  $("#compose").classList.toggle("hidden", tab === "chats" && !chat);
  $("#start").classList.toggle("hidden", tab === "feed" || !!chat);
  if (tab === "feed") {
    posts = data.posts;
    $("#list").innerHTML = data.posts.map(p => `<div class="panel">${face(p)}<strong>${esc(p.name)}</strong><p>${esc(p.text)}</p>${picture(p)}
      <div class="row">${["👍", "❤️", "😂"].map(e => `<button class="${p.reactions.some(r => r.emoji === e && r.user_id === data.me) ? "on" : "quiet"}" data-react="${e}" data-id="${p.id}">${e} ${p.reactions.filter(r => r.emoji === e).length}</button>`).join("")}
      ${data.dad || p.user_id === data.me ? `<button class="quiet" data-delete="${p.id}">Delete</button>` : ""}</div>
      ${p.reactions.length ? `<button class="quiet" data-who="${p.id}">Reactions (${p.reactions.length})</button>` : ""}
      ${p.comments.map(c => `<p>${face(c)}<strong>${esc(c.name)}:</strong> ${esc(c.text)}</p>`).join("")}
      <form data-comment="${p.id}" class="row"><input placeholder="Comment…" required><button class="quiet">Post</button></form></div>`).join("");
  } else if (chat) {
    $("#list").innerHTML = `<button class="quiet" data-back>← All chats</button>` + data.messages.slice().reverse().map(m => `<div class="panel">${face(m)}<strong>${m.user_id === data.me ? "You" : esc(m.name)}</strong><p>${esc(m.text)}</p>${picture(m)}</div>`).join("");
  } else {
    $("#start").innerHTML = `<h2>New chat</h2>${data.people.map(p => `<label><input type="checkbox" value="${p.id}" style="width:auto"> ${esc(p.name)}</label>`).join("")}<input id="name" placeholder="Group name (optional)"><button class="secondary" data-new>Start chat</button>`;
    $("#list").innerHTML = data.chats.map(c => `<button class="quiet panel" style="width:100%" data-open="${c.id}">${esc(c.name || c.others || "Chat")}</button>`).join("");
  }
  showPics();
  showFaces();
}
const refresh = () => draw(true).catch(e => $("#note").textContent = e.message);
for (const t of ["feed", "chats"]) $("#tab-" + t).onclick = () => {
  tab = t; chat = null;
  $("#tab-feed").className = t === "feed" ? "on" : "quiet";
  $("#tab-chats").className = t === "chats" ? "on" : "quiet";
  refresh();
};
document.body.addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  const d = b.dataset;
  if (d.who) {
    $("#who-list").innerHTML = posts.find(p => p.id === d.who).reactions.map(r => `<p>${face(r)}<strong>${esc(r.name)}</strong> ${r.emoji}</p>`).join("");
    $("#who").classList.remove("hidden");
    return showFaces();
  }
  if ("close" in d) return $("#who").classList.add("hidden");
  if (d.react) await api("react", { postId: d.id, emoji: d.react });
  else if (d.delete) { if (!confirm("Delete this post?")) return; await api("delete", { postId: d.delete }); }
  else if (d.open) chat = d.open;
  else if ("back" in d) chat = null;
  else if ("new" in d) {
    const members = [...document.querySelectorAll("#start :checked")].map(x => x.value);
    if (!members.length) return;
    chat = (await api("chat", { members, name: $("#name").value })).id;
  } else return;
  refresh();
});
$("#list").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.target, input = form.querySelector("input");
  await api("comment", { postId: form.dataset.comment, text: input.value });
  input.blur(); refresh();
});
// Shrink photos before sending.
async function shrink(file) {
  const img = await createImageBitmap(file);
  const s = Math.min(1, 1280 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = img.width * s; c.height = img.height * s;
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.8);
}
$("#compose").onsubmit = async e => {
  e.preventDefault();
  const button = e.target.querySelector("button"); button.disabled = true; $("#note").textContent = "";
  try {
    const file = $("#file").files[0];
    await api(chat ? "message" : "post", { chat, text: $("#text").value, image: file && await shrink(file) });
    e.target.reset(); await draw(true);
  } catch (err) { $("#note").textContent = err.message; }
  button.disabled = false;
};
refresh();
setInterval(() => draw().catch(() => {}), 8000);
