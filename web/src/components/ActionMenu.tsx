import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import Icon, { type IconName } from './Icon'
import { IconButton } from './Button'

export interface ActionMenuItem {
  label: string
  icon?: IconName
  disabled?: boolean
  onSelect: () => void
}

interface Props {
  label: string
  icon: IconName
  items: readonly ActionMenuItem[]
  disabled?: boolean
}

export default function ActionMenu({ label, icon, items, disabled = false }: Props) {
  const [isOpen, setIsOpen] = useState(false)
  const [isMounted, setIsMounted] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const focusLastItem = useRef(false)

  useEffect(() => {
    if (!isOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const enabledItems = itemRefs.current.filter(
      (item): item is HTMLButtonElement => !!item && !item.disabled,
    )
    const target = focusLastItem.current
      ? enabledItems[enabledItems.length - 1]
      : enabledItems[0]
    target?.focus()
  }, [isOpen])

  function setOpenFromKeyboard(atEnd = false) {
    focusLastItem.current = atEnd
    setIsMounted(true)
    setIsOpen(true)
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabledItems = itemRefs.current.filter(
      (item): item is HTMLButtonElement => !!item && !item.disabled,
    )
    const currentIndex = enabledItems.indexOf(document.activeElement as HTMLButtonElement)

    if (event.key === 'Escape') {
      event.preventDefault()
      setIsOpen(false)
      triggerRef.current?.focus()
      return
    }

    let nextIndex: number | null = null
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % enabledItems.length
    if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + enabledItems.length) % enabledItems.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = enabledItems.length - 1
    if (nextIndex !== null && enabledItems.length > 0) {
      event.preventDefault()
      enabledItems[nextIndex]?.focus()
    }
  }

  return (
    <div
      className="action-menu"
      ref={rootRef}
      onBlur={(event) => {
        const nextFocused = event.relatedTarget as Node | null
        if (!nextFocused || !event.currentTarget.contains(nextFocused)) setIsOpen(false)
      }}
    >
      <IconButton
        ref={triggerRef}
        type="button"
        className="action-menu-trigger"
        label={label}
        icon={<><Icon name={icon} size={19} /><Icon name="chevron-down" size={14} /></>}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={menuId}
        disabled={disabled || items.length === 0}
        onClick={() => {
          if (isOpen) setIsOpen(false)
          else setOpenFromKeyboard()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpenFromKeyboard()
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setOpenFromKeyboard(true)
          }
        }}
      />
      {isMounted && (
        <div
          className={`action-menu-list${isOpen ? '' : ' is-closing'}`}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
          onAnimationEnd={(event) => {
            if (!isOpen && event.animationName === 'action-menu-exit') setIsMounted(false)
          }}
        >
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={(element) => { itemRefs.current[index] = element }}
              type="button"
              className="action-menu-item"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                item.onSelect()
                setIsOpen(false)
                triggerRef.current?.focus()
              }}
            >
              {item.icon && <Icon name={item.icon} size={17} />}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
