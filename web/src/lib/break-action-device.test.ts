import { strictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import {
  BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE,
  COARSE_POINTER_MEDIA_QUERY,
  isBreakActionAllowed,
  MAX_MOBILE_BREAK_ACTION_WIDTH,
  subscribeToBreakActionDevice,
} from './break-action-device.ts'

test('restricts normal mobile viewports', () => {
  strictEqual(isBreakActionAllowed({
    viewportWidth: MAX_MOBILE_BREAK_ACTION_WIDTH,
    maxTouchPoints: 5,
    hasCoarsePrimaryPointer: true,
  }), false)
})

test('continues restricting a phone using Chrome Desktop site mode', () => {
  strictEqual(isBreakActionAllowed({
    viewportWidth: 1200,
    maxTouchPoints: 5,
    hasCoarsePrimaryPointer: true,
  }), false)
})

test('allows normal desktop devices', () => {
  strictEqual(isBreakActionAllowed({
    viewportWidth: 1440,
    maxTouchPoints: 0,
    hasCoarsePrimaryPointer: false,
  }), true)
  strictEqual(isBreakActionAllowed({
    viewportWidth: MAX_MOBILE_BREAK_ACTION_WIDTH + 1,
    maxTouchPoints: 0,
    hasCoarsePrimaryPointer: false,
  }), true)
})

test('allows a touch-capable laptop with a fine primary pointer', () => {
  strictEqual(isBreakActionAllowed({
    viewportWidth: 1440,
    maxTouchPoints: 10,
    hasCoarsePrimaryPointer: false,
  }), true)
})

test('uses the required mobile break-action notice', () => {
  strictEqual(
    BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE,
    'Break actions are available only on laptop/desktop.',
  )
})

test('updates on resize, orientation, and coarse-pointer media changes', () => {
  class DeviceEventTarget extends EventTarget {
    readonly coarsePointer = new EventTarget()

    matchMedia(query: string): EventTarget {
      strictEqual(query, COARSE_POINTER_MEDIA_QUERY)
      return this.coarsePointer
    }
  }

  const target = new DeviceEventTarget()
  let changes = 0
  const unsubscribe = subscribeToBreakActionDevice(() => {
    changes += 1
  }, target)

  target.dispatchEvent(new Event('resize'))
  target.dispatchEvent(new Event('orientationchange'))
  target.coarsePointer.dispatchEvent(new Event('change'))
  strictEqual(changes, 3)

  unsubscribe()
  target.dispatchEvent(new Event('resize'))
  target.coarsePointer.dispatchEvent(new Event('change'))
  strictEqual(changes, 3)
})
