import type { ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'

export interface PageBreadcrumb {
  label: string
  to?: To
  state?: unknown
}

interface Props {
  title: string
  description?: ReactNode
  breadcrumbs?: PageBreadcrumb[]
  actions?: ReactNode
}

export default function PageHeader({
  title,
  description,
  breadcrumbs = [],
  actions,
}: Props) {
  return (
    <header className="page-header">
      {breadcrumbs.length > 0 && (
        <nav className="breadcrumb-nav" aria-label="Breadcrumb">
          <ol className="breadcrumbs">
            {breadcrumbs.map((breadcrumb, index) => (
              <li key={`${breadcrumb.label}-${index}`}>
                {breadcrumb.to ? (
                  <Link to={breadcrumb.to} state={breadcrumb.state}>{breadcrumb.label}</Link>
                ) : (
                  <span aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}>
                    {breadcrumb.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="page-header-row">
        <div className="page-header-copy">
          <h1 className="page-header-title">{title}</h1>
          {description && <div className="page-header-description">{description}</div>}
        </div>
        {actions && <div className="page-header-actions">{actions}</div>}
      </div>
    </header>
  )
}
