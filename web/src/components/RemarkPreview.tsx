import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export default function RemarkPreview({ remark }: { remark: string | null }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | null>(null)
  const pointerType = useRef<string | null>(null)
  const tooltipId = `remark-tooltip-${useId()}`

  const cancelScheduledClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  const scheduleClose = useCallback(() => {
    cancelScheduledClose()
    closeTimer.current = window.setTimeout(() => setOpen(false), 160)
  }, [cancelScheduledClose])

  const positionTooltip = useCallback(() => {
    const trigger = triggerRef.current
    const tooltip = tooltipRef.current
    if (!trigger || !tooltip) return

    const triggerRect = trigger.getBoundingClientRect()
    if (
      triggerRect.bottom < 0
      || triggerRect.top > window.innerHeight
      || triggerRect.right < 0
      || triggerRect.left > window.innerWidth
    ) {
      tooltip.style.visibility = 'hidden'
      return
    }

    const tooltipRect = tooltip.getBoundingClientRect()
    const margin = 12
    const gap = 8
    const left = Math.max(
      margin,
      Math.min(triggerRect.left, window.innerWidth - tooltipRect.width - margin),
    )
    const below = triggerRect.bottom + gap
    const top = below + tooltipRect.height <= window.innerHeight - margin
      ? below
      : Math.max(margin, triggerRect.top - tooltipRect.height - gap)

    tooltip.style.left = `${left}px`
    tooltip.style.top = `${top}px`
    tooltip.style.visibility = 'visible'
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    positionTooltip()
    window.addEventListener('resize', positionTooltip)
    window.addEventListener('scroll', positionTooltip, true)
    return () => {
      window.removeEventListener('resize', positionTooltip)
      window.removeEventListener('scroll', positionTooltip, true)
    }
  }, [open, positionTooltip])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (
        target instanceof Node
        && !triggerRef.current?.contains(target)
        && !tooltipRef.current?.contains(target)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => () => cancelScheduledClose(), [cancelScheduledClose])

  if (!remark || !remark.trim()) return <span>—</span>

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="remark-preview-trigger"
        aria-label="View full remark"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={tooltipId}
        aria-describedby={open ? tooltipId : undefined}
        onPointerDown={(event) => { pointerType.current = event.pointerType }}
        onClick={(event) => {
          if (event.detail === 0) {
            setOpen(true)
          } else if (pointerType.current === 'touch') {
            setOpen((value) => !value)
          } else {
            setOpen(true)
          }
          pointerType.current = null
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch') return
          cancelScheduledClose()
          setOpen(true)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') scheduleClose()
        }}
        onFocus={() => {
          if (pointerType.current !== null) return
          cancelScheduledClose()
          setOpen(true)
        }}
        onBlur={scheduleClose}
      >
        {remark}
      </button>
      {open && createPortal(
        <div
          ref={tooltipRef}
          id={tooltipId}
          className="remark-preview-tooltip"
          role="tooltip"
          onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') cancelScheduledClose()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'touch') scheduleClose()
          }}
        >
          {remark}
        </div>,
        document.body,
      )}
    </>
  )
}
