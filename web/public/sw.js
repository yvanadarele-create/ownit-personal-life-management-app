// OWNIT service worker: push reminders only (no offline caching of private data).
self.addEventListener("push", (event) => {
  let data = { title: "OWNIT", body: "A habit is waiting for you.", url: "/" };
  try { data = { ...data, ...event.data.json() }; } catch {}
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: "/icon.svg", badge: "/icon.svg", data: { url: data.url }, tag: "ownit-reminder" }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((list) => {
    for (const c of list) if ("focus" in c) return c.focus();
    return clients.openWindow(event.notification.data?.url || "/");
  }));
});
