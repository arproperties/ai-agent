// The sign of JNRPro: the same house as on the phone's home screen (phone/android/app/src/main/res).
export default function Logo({ size = 64, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="JNRPro" className={className}>
      <rect width="64" height="64" rx="14" className="fill-p1" />
      <path d="M32 14.5 50 29.2c.9.8 1.1 2 .4 2.9-.7.9-2 1-2.9.3L46.5 31.6V46a3 3 0 0 1-3 3h-23a3 3 0 0 1-3-3V31.6l-1 .8c-.9.7-2.2.6-2.9-.3-.7-.9-.5-2.1.4-2.9Z" fill="#fff" />
      <path d="M32 30.5a4.2 4.2 0 0 0-2.2 7.8L28.6 43h6.8l-1.2-4.7a4.2 4.2 0 0 0-2.2-7.8Z" className="fill-p1" />
    </svg>
  );
}
