self.addEventListener('push', (event) => {
  event.waitUntil(self.registration.showNotification('Harbor', { body: 'メンションが届きました。' }))
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/'))
})
