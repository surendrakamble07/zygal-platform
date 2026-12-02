import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: 'regular' | 'compact'
  icon?: ReactNode
  endIcon?: ReactNode
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'regular',
    icon,
    endIcon,
    className = '',
    children,
    ...props
  },
  ref,
) {
  const variantClass = {
    primary: '',
    secondary: 'secondary',
    quiet: 'link',
    danger: 'danger',
  }[variant]
  const classes = ['ui-button', `ui-button-${variant}`, `ui-button-${size}`, variantClass, className]
    .filter(Boolean)
    .join(' ')

  return (
    <button {...props} ref={ref} className={classes}>
      {icon && <span className="ui-button-icon">{icon}</span>}
      {children}
      {endIcon && <span className="ui-button-icon">{endIcon}</span>}
    </button>
  )
})

interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon' | 'endIcon'> {
  label: string
  icon: ReactNode
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'secondary', className = '', ...props },
  ref,
) {
  return (
    <Button
      {...props}
      ref={ref}
      variant={variant}
      className={`ui-icon-button icon-tooltip ${className}`.trim()}
      aria-label={label}
      title={label}
      data-tooltip={label}
    >
      {icon}
    </Button>
  )
})

export default Button
