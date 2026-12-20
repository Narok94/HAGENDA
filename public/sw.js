// Repetition is scheduled on the server, without client timers.
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch { payload = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(payload.title || 'HAGENDA', {
    body: payload.body || 'Você tem uma atividade pendente.', icon: '/icon-180.png', badge: '/icon-180.png',
    tag: payload.tag || 'hagenda', renotify: true, data: payload.data || {},
    actions: payload.data?.token ? [{ action: 'confirm', title: 'Confirmar' }, { action: 'snooze', title: 'Adiar' }, { action: 'open', title: 'Abrir' }] : [{ action: 'open', title: 'Abrir' }]
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    if (['confirm', 'snooze'].includes(event.action) && data.token) {
      try {
        const response = await fetch('/api/reminder-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: event.action, token: data.token }) });
        if (!response.ok) throw new Error('action failed');
        const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) client.postMessage({ type: 'reminder-updated' });
        const notifications = await self.registration.getNotifications({ tag: event.notification.tag });
        for (const notification of notifications) notification.close();
        return;
      } catch { /* Open a visible retry flow. */ }
    }
    const url = new URL('/', self.location.origin);
    if (data.id) url.searchParams.set('activity', data.id);
    if (data.date) url.searchParams.set('date', data.date);
    if (data.token) url.hash = new URLSearchParams({ reminderToken: data.token }).toString();
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('navigate' in client) { await client.navigate(url.href); return client.focus(); }
    }
    return clients.openWindow(url.href);
  })());
});
// Quando o navegador/iOS rotaciona ou expira a inscrição push, reinscreve com
// as mesmas options (inclui a applicationServerKey antiga, já que o SW não tem
// acesso à VITE_VAPID_PUBLIC_KEY) e reenvia ao servidor, sem precisar abrir o
// app e clicar em ativar de novo. Falha aqui é silenciosa: a abertura do app
// também renova a inscrição se a permissão já estiver concedida.
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    try {
      const subscription = event.newSubscription
        || await self.registration.pushManager.subscribe(event.oldSubscription?.options || { userVisibleOnly: true });
      const json = subscription.toJSON();
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;
      if (!subscription.endpoint || !p256dh || !auth) return;
      await fetch('/api/subscribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: subscription.endpoint, p256dh, auth })
      });
    } catch { /* Renovação silenciosa na abertura do app cobre a falha. */ }
  })());
});
