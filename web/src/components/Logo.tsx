export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#0f766e" />
      <path d="M7 20c4-9 14-9 18 0" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="25" cy="20" r="2.5" fill="#fff" />
      <circle cx="7" cy="20" r="2.5" fill="#99f6e4" />
    </svg>
  )
}
