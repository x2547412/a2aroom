export default `
// Notification-only service worker. No request interception or local message cache.
self.addEventListener('push', event => {
  const {body}=event.data.json()
  event.waitUntil(self.registration.showNotification('A2aroom',{body,icon:'/icons/brand-mark.png'}))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/?notifications=1'))
})
`
