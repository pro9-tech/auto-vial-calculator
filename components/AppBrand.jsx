// 로고 + 앱 이름 (jt-core 6절) — 로컬 public/brand/logo 경로를 우선 사용합니다.
const LOGO = '/brand/logo'

export default function AppBrand({
  title = 'Janytree',
  subtitle = 'Auto Vial Calculator',
  href = '/',
}) {
  return (
    <a className="jt-appbrand" href={href}>
      <span className="jt-logo">
        <img className="on-light" src={`${LOGO}/logo-mark.svg`} alt="Janytree" />
        <img className="on-dark" src={`${LOGO}/logo-mark-light.svg`} alt="Janytree" />
      </span>
      <span
        className="jt-appbrand-name"
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          lineHeight: 'var(--lh-tight)',
        }}
      >
        <span
          style={{
            fontSize: 'var(--fs-base)',
            fontWeight: 700,
            color: 'var(--color-text)',
            letterSpacing: '-0.01em',
          }}
        >
          {title}
        </span>
        <span
          style={{
            fontSize: 'var(--fs-xs)',
            fontWeight: 600,
            color: 'var(--color-text)',
            letterSpacing: '0.02em',
          }}
        >
          {subtitle}
        </span>
      </span>
    </a>
  )
}
