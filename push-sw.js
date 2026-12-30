self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification(
      "Please check your Mark Busy or Free status.",
      {
        tag: "zygal-hourly-reminder",
        data: { url: self.registration.scope },
      },
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  event.waitUntil(
    (async () => {
      const appUrl = self.registration.scope;
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      for (const client of windows) {
        if (client.url.startsWith(appUrl)) {
          await client.focus();
          return;
        }
      }

      await self.clients.openWindow(appUrl);
    })(),
  );
});
