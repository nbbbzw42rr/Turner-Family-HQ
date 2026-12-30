self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data.json(); } catch {}
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || "SOS alert", {
      body: data.body || "Open TURNER HQ now.",
      icon: "icon-192.png",
      tag: data.tag || "sos",
      renotify: true,
      requireInteraction: true,
      vibrate: [500, 200, 500, 200, 500]
    });
    for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage("sos");
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return open ? open.focus() : self.clients.openWindow("./");
  })());
});
