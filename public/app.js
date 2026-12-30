
const APP_VERSION = "0.1.0";
const APP_NAME = "TURNER HQ";
const API = ""; // the site and the Worker share one address
const $ = (s) => document.querySelector(s);
let token = localStorage.getItem("hq-token") || "", me = null, members = [], chores = [];
const photos = {};

function request(path, options={}) {
  return fetch(API + path, {
    ...options,
    headers: {
      ...(options.body instanceof ArrayBuffer ? {} : {"Content-Type":"application/json"}),
      ...(token ? {"Authorization":"Bearer "+token} : {}),
      ...(options.headers || {})
    }
  }).then(async r => {
    const data = r.headers.get("Content-Type")?.includes("application/json") ? await r.json() : r;
    if (!r.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: r.status });
    return data;
  });
}
function showApp(on) {
  $("#login-view").classList.toggle("hidden", on);
  $("#app-view").classList.toggle("hidden", !on);
  $("#logout").classList.toggle("hidden", !on);
}
function avatar(person) {
  return person.photo_key ? `<img data-photo="${escapeHtml(person.photo_key)}" alt="">` : "🙂";
}
// Photos need the login token, so they are fetched and then shown.
function showPhotos() {
  document.querySelectorAll("img[data-photo]").forEach(async img => {
    const key = img.dataset.photo;
    photos[key] ||= request("/api/photos/" + encodeURIComponent(key)).then(r => r.blob()).then(b => URL.createObjectURL(b));
    try { img.src = await photos[key]; } catch { delete photos[key]; }
  });
}
function escapeHtml(v="") {
  return String(v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
async function load() {
  const data = await request("/api/me");
  me = data.user;
  localStorage.setItem("hq-me", JSON.stringify(me));
  sosOnLogin(me);
  $("#household-name").textContent = data.household?.name || "OUR FAMILY";
  $("#welcome-title").textContent = `Hello, ${me.display_name}!`;
  $("#welcome-subtitle").textContent = me.role === "dad" ? "Your family control room is ready." : "Ready to earn some stars?";
  $("#my-points").textContent = me.points;
  $("#my-avatar").innerHTML = avatar(me);
  $("#dad-tools").classList.toggle("hidden", me.role !== "dad");
  $("#chores-heading").textContent = me.role === "dad" ? "All family chores" : "My chores";
  await refresh();
}
async function refresh() {
  const [m,c] = await Promise.all([request("/api/members"),request("/api/chores")]);
  members = m.members; chores = c.chores;
  const mine = chores.filter(x => x.status === "assigned" || x.status === "completed");
  $("#todo-count").textContent = mine.filter(x=>x.status==="assigned").length;
  $("#done-count").textContent = chores.filter(x=>x.status==="approved").length;
  renderChores(); renderMembers(); renderLeaderboard(); renderSelectors(); showPhotos();
}
function renderChores() {
  const list = $("#chores-list");
  if (!chores.length) { list.innerHTML = '<p class="hint">No chores yet. Dad can add the first one above.</p>'; return; }
  list.innerHTML = chores.map(c => {
    const status = c.status === "approved" ? "Approved ✓" : c.status === "completed" ? "Waiting for Dad" : "To do";
    const action = c.status === "assigned"
      ? `<button data-complete="${c.id}">${me.role==="dad"?"Complete":"I've done it!"}</button>`
      : c.status === "completed" && me.role==="dad" ? `<button data-approve="${c.id}">Approve ✓</button>` : `<button disabled>${status}</button>`;
    const adminActions = me.role==="dad" ? `<button class="quiet" data-edit-chore="${c.id}">Edit</button><button class="quiet" data-delete-chore="${c.id}">Delete</button>` : "";
    return `<article class="chore"><span class="chore-icon">🧹</span><div class="chore-info"><strong>${escapeHtml(c.title)}</strong><small>${escapeHtml(c.assigned_name||"Unassigned")} · ⭐ ${c.points} points · ${status}</small></div>${action}${adminActions}</article>`;
  }).join("");
  list.querySelectorAll("[data-complete]").forEach(b=>b.onclick=async()=>{await request(`/api/chores/${b.dataset.complete}/complete`,{method:"POST",body:"{}"});await load();});
  list.querySelectorAll("[data-approve]").forEach(b=>b.onclick=async()=>{await request(`/api/chores/${b.dataset.approve}/approve`,{method:"POST",body:"{}"});await load();});
  list.querySelectorAll("[data-edit-chore]").forEach(b=>b.onclick=async()=>{
    const c=chores.find(x=>x.id===b.dataset.editChore);
    const title=prompt("Chore name:",c.title); if(title===null || !title.trim()) return;
    const points=prompt("Points:",String(c.points)); if(points===null) return;
    const assignedTo=prompt("Assign to member username (leave blank to keep current):", "");
    const payload={title:title.trim(),points:Number(points)};
    if(assignedTo && assignedTo.trim()){
      const member=members.find(m=>m.username.toLowerCase()===assignedTo.trim().toLowerCase());
      if(!member){alert("No family member found with that username.");return;}
      payload.assignedTo=member.id;
    }
    await request(`/api/chores/${c.id}`,{method:"PATCH",body:JSON.stringify(payload)});await refresh();
  });
  list.querySelectorAll("[data-delete-chore]").forEach(b=>b.onclick=async()=>{
    if(confirm("Delete this chore?")){await request(`/api/chores/${b.dataset.deleteChore}`,{method:"DELETE"});await refresh();}
  });
}
function renderMembers() {
  $("#members-list").innerHTML = members.map(m=>`<div class="person"><div class="avatar">${avatar(m)}</div><div class="person-info"><strong>${escapeHtml(m.display_name)}</strong><small>${m.co?"Mum / Admin":m.role==="dad"?"Dad / Admin":"Family member"} · ⭐ ${m.points} points · ${m.active?"Active":"Inactive"}</small></div>${me.role==="dad" && m.role==="member" ? `<button class="quiet" data-edit-member="${m.id}">Edit</button><button class="quiet" data-toggle-member="${m.id}" data-active="${m.active?0:1}">${m.active?"Pause":"Activate"}</button><button class="quiet" data-remove-member="${m.id}">Remove</button>`:""}</div>`).join("");
  const mainDad=!members.find(x=>x.id===me.id)?.co;
  $("#member-admin").classList.toggle("hidden",!mainDad);
  if(mainDad) members.forEach((m,i)=>{ if(m.co) $("#members-list").children[i].insertAdjacentHTML("beforeend",`<button class="quiet" data-remove-member="${m.id}">Remove</button>`); });
  $("#members-list").querySelectorAll("[data-edit-member]").forEach(b=>b.onclick=async()=>{
    const m=members.find(x=>x.id===b.dataset.editMember);
    const name=prompt("Family member's name:",m.display_name);
    if(name && name.trim()){await request(`/api/members/${m.id}`,{method:"PATCH",body:JSON.stringify({name:name.trim()})});await refresh();}
  });
  $("#members-list").querySelectorAll("[data-remove-member]").forEach(b=>b.onclick=async()=>{
    const m=members.find(x=>x.id===b.dataset.removeMember);
    if(!confirm(`Remove ${m.display_name} for good? This can't be undone.`)) return;
    try{await request(`/api/members/${m.id}`,{method:"DELETE"});await refresh();$("#admin-message").textContent="Family member removed.";}
    catch(err){$("#admin-message").textContent=err.message;}
  });
  $("#members-list").querySelectorAll("[data-toggle-member]").forEach(b=>b.onclick=async()=>{
    await request(`/api/members/${b.dataset.toggleMember}`,{method:"PATCH",body:JSON.stringify({active:b.dataset.active==="1"})});await refresh();
  });
}
function renderLeaderboard() {
  $("#leaderboard").innerHTML = [...members].sort((a,b)=>b.points-a.points).map((m,i)=>`<div class="leader"><div class="leader-name"><span>${["🥇","🥈","🥉"][i]||"⭐"}</span><div class="avatar">${avatar(m)}</div><strong>${escapeHtml(m.display_name)}</strong></div><strong>${m.points} ⭐</strong></div>`).join("");
}
function renderSelectors() {
  const options = members.filter(m=>m.active).map(m=>`<option value="${m.id}">${escapeHtml(m.display_name)}</option>`).join("");
  $("#assignee").innerHTML = '<option value="">Choose family member</option>'+options;
  $("#photo-member").innerHTML = '<option value="">Choose family member</option>'+options;
}
$("#login-form").addEventListener("submit",async e=>{
  e.preventDefault(); $("#login-error").textContent="";
  const f=new FormData(e.currentTarget);
  try { const d=await fetch(API+"/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:f.get("username"),password:f.get("password")})}).then(async r=>{const x=await r.json();if(!r.ok)throw Error(x.error);return x;});
    token=d.token; localStorage.setItem("hq-token",token); showApp(true); await load();
  } catch(err){$("#login-error").textContent=err.message;}
});
function forgetLogin(){ token="";me=null;localStorage.removeItem("hq-token");localStorage.removeItem("hq-me");showApp(false); }
$("#logout").onclick=async()=>{await sosOnLogout();try{await request("/api/logout",{method:"POST",body:"{}"});}catch{} forgetLogin();};
$("#member-form").onsubmit=async e=>{
  e.preventDefault();const form=e.currentTarget,f=new FormData(form);
  const button=form.querySelector("button"),message=$("#member-message");
  button.disabled=true;message.textContent="Adding…";
  try{await request("/api/members",{method:"POST",body:JSON.stringify({name:f.get("name"),username:f.get("username"),password:f.get("password"),admin:f.has("admin")})});form.reset();await refresh();message.textContent="Family member added.";}
  catch(err){message.textContent=err.message;}
  finally{button.disabled=false;}
};
$("#chore-form").onsubmit=async e=>{
  e.preventDefault();const form=e.currentTarget,f=new FormData(form);
  try{await request("/api/chores",{method:"POST",body:JSON.stringify({title:f.get("title"),description:f.get("description"),assignedTo:f.get("assignedTo"),points:Number(f.get("points")),dueDate:f.get("dueDate")||null})});form.reset();await refresh();}
  catch(err){$("#admin-message").textContent=err.message;}
};
$("#upload-photo").onclick=async()=>{
  const id=$("#photo-member").value,file=$("#photo-file").files[0];
  if(!id||!file){$("#admin-message").textContent="Choose a family member and a photo first.";return;}
  try{const result=await request(`/api/members/${id}/photo`,{method:"POST",headers:{"Content-Type":file.type},body:await file.arrayBuffer()});$("#admin-message").textContent="Photo uploaded.";await refresh();}
  catch(err){$("#admin-message").textContent=err.message;}
};
// Stay logged in, so the SOS button is there when the app is opened.
async function start() {
  if (!token) return showApp(false);
  showApp(true);
  try { await load(); }
  catch (err) {
    if (err.status === 401) return forgetLogin();
    const saved = localStorage.getItem("hq-me");
    if (saved) { me = JSON.parse(saved); sosOnLogin(me); }
  }
}
window.addEventListener("DOMContentLoaded", start);
