// Lets Chrome / Edge / Android install Al-Nisour Monitor as an app (an icon, its own window).
// It does not keep old copies: everything always comes fresh from the monitor.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
