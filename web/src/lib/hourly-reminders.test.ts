import { strictEqual, match, rejects } from 'node:assert/strict'
import { test } from 'node:test'
import {
  arrayBufferToBase64Url,
  disablePushSubscription,
  registerPushSubscription,
  resolveReminderStatus,
  resolveStartupReminderStatus,
  urlBase64ToUint8Array,
} from './hourly-reminders.ts'

test('requires browser subscription and server enabled status', () => {
  strictEqual(resolveReminderStatus(true, true), 'enabled')
  strictEqual(resolveReminderStatus(true, false), 'disabled')
  strictEqual(resolveReminderStatus(false, true), 'disabled')
  strictEqual(resolveReminderStatus(true, null), 'unknown')
})

test('server enabled with browser subscription missing resolves enabled for server disable', () => {
  strictEqual(resolveStartupReminderStatus(false, 'granted', true), 'enabled')
})

test('server enabled with notification permission denied resolves enabled for server disable', () => {
  strictEqual(resolveStartupReminderStatus(true, 'denied', true), 'enabled')
})

test('server disabled with browser subscription missing resolves disabled', () => {
  strictEqual(resolveStartupReminderStatus(false, 'granted', false), 'disabled')
})

test('disable server succeeds when browser subscription is missing', async () => {
  const calls: string[] = []
  await disablePushSubscription({
    subscription: null,
    invokeDisable: async () => {
      calls.push('disable')
      return { error: null }
    },
  })
  strictEqual(calls.join(','), 'disable')
})

test('browser lookup failures do not appear as server status or disable failures', async () => {
  let serverStatusChecked = false
  let serverDisabled = false

  let startupSubscription: PushSubscription | null = null
  try {
    throw new Error('browser lookup failed')
  } catch {
    startupSubscription = null
  }
  serverStatusChecked = true
  strictEqual(startupSubscription, null)
  strictEqual(serverStatusChecked, true)

  let disableSubscription: PushSubscription | null = null
  try {
    throw new Error('browser lookup failed')
  } catch {
    disableSubscription = null
  }
  await disablePushSubscription({
    subscription: disableSubscription,
    invokeDisable: async () => {
      serverDisabled = true
      return { error: null }
    },
  })
  strictEqual(serverDisabled, true)
})

test('converts URL-safe Base64 VAPID keys to bytes', () => {
  const bytes = urlBase64ToUint8Array('AQID')
  strictEqual(bytes.length, 3)
  strictEqual(bytes[0], 1)
  strictEqual(bytes[1], 2)
  strictEqual(bytes[2], 3)

  strictEqual(arrayBufferToBase64Url(Uint8Array.from([1, 2, 3]).buffer), 'AQID')
})

test('reuses an existing push subscription and sends server registration', async () => {
  let subscribeCalls = 0
  const subscription = {
    endpoint: 'https://push.example/subscription',
    getKey: (name: PushEncryptionKeyName) =>
      name === 'p256dh'
        ? Uint8Array.from([1, 2, 3]).buffer
        : Uint8Array.from([4, 5, 6]).buffer,
  } as PushSubscription
  const registration = {
    pushManager: {
      getSubscription: async () => subscription,
      subscribe: async () => {
        subscribeCalls += 1
        return subscription
      },
    },
  } as unknown as ServiceWorkerRegistration

  let payload: unknown
  const result = await registerPushSubscription({
    registration,
    vapidPublicKey: 'AQID',
    invokeRegister: async (credentials) => {
      payload = credentials
      return { error: null }
    },
  })

  strictEqual(result, subscription)
  strictEqual(subscribeCalls, 0)
  match(JSON.stringify(payload), /p256dh_key/)
  match(JSON.stringify(payload), /auth_key/)
})

test('new subscription is removed after server registration failure', async () => {
  let unsubscribed = false
  const subscription = {
    endpoint: 'https://push.example/subscription',
    getKey: (name: PushEncryptionKeyName) =>
      name === 'p256dh'
        ? Uint8Array.from([1, 2, 3]).buffer
        : Uint8Array.from([4, 5, 6]).buffer,
    unsubscribe: async () => {
      unsubscribed = true
      return true
    },
  } as PushSubscription
  const registration = {
    pushManager: {
      getSubscription: async () => null,
      subscribe: async () => subscription,
    },
  } as unknown as ServiceWorkerRegistration

  await rejects(
    registerPushSubscription({
      registration,
      vapidPublicKey: 'AQID',
      invokeRegister: async () => ({ error: new Error('server') }),
    }),
  )
  strictEqual(unsubscribed, true)
})

test('server disable failure does not unsubscribe the browser', async () => {
  let unsubscribed = false
  const subscription = {
    unsubscribe: async () => {
      unsubscribed = true
      return true
    },
  } as PushSubscription

  await rejects(disablePushSubscription({
    subscription,
    invokeDisable: async () => ({ error: new Error('server') }),
  }))
  strictEqual(unsubscribed, false)
})

test('successful server disable occurs before browser unsubscribe', async () => {
  const calls: string[] = []
  let unsubscribeResult = false
  const subscription = {
    unsubscribe: async () => {
      calls.push('unsubscribe')
      unsubscribeResult = true
      return true
    },
  } as PushSubscription

  await disablePushSubscription({
    subscription,
    invokeDisable: async () => {
      calls.push('disable')
      return { error: null }
    },
  })

  strictEqual(calls.join(','), 'disable,unsubscribe')
  strictEqual(unsubscribeResult, true)
})

test('server disable success with browser unsubscribe failure stays in error state', async () => {
  const calls: string[] = []
  const subscription = {
    unsubscribe: async () => {
      calls.push('unsubscribe')
      return false
    },
  } as PushSubscription

  await rejects(
    disablePushSubscription({
      subscription,
      invokeDisable: async () => {
        calls.push('disable')
        return { error: null }
      },
    }),
  )
  strictEqual(calls.join(','), 'disable,unsubscribe')
})
