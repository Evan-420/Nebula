export function OrbitMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="orb-core" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7eb8da" />
          <stop offset="100%" stopColor="#a99bd4" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="7.5" fill="url(#orb-core)" />
      <ellipse
        cx="24"
        cy="24"
        rx="20"
        ry="8.5"
        stroke="rgba(255,255,255,0.4)"
        strokeWidth="1"
        transform="rotate(-24 24 24)"
      />
      <ellipse
        cx="24"
        cy="24"
        rx="20"
        ry="8.5"
        stroke="rgba(255,255,255,0.2)"
        strokeWidth="1"
        transform="rotate(38 24 24)"
      />
      <circle cx="41.5" cy="16.5" r="2" fill="#7eb8da" />
      <circle cx="8" cy="30" r="1.5" fill="#a99bd4" />
    </svg>
  )
}
