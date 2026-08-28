interface Props {
  size?: number
  animated?: boolean
}

export default function CSSLogo({ size = 64, animated = false }: Props) {
  return (
    <img
      src="/develop/css-logo.png"
      alt="CSS Logo"
      width={size}
      height={size}
      style={{
        objectFit: 'contain',
        borderRadius: 4,
        ...(animated ? { animation: 'float 4s ease-in-out infinite' } : {})
      }}
    />
  )
}