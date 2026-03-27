type IconProps = { size?: number; className?: string };

export function IconMic({ size = 16, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
      <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
    </svg>
  );
}

export function IconSpeaker({ size = 14, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
    </svg>
  );
}

/** Stop square — end read-aloud playback */
export function IconStopSquare({ size = 14, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M6 6h12v12H6z" />
    </svg>
  );
}

/** Side-view cargo ship: hull, deck house, funnel */
export function IconShipments({ size = 18, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M2 17.5c0 .28.22.5.5.5h19c.28 0 .5-.22.5-.5 0-.13-.05-.25-.14-.35l-2.2-2.75a.5.5 0 0 0-.39-.19H4.73a.5.5 0 0 0-.39.19l-2.2 2.75a.5.5 0 0 0-.14.35Z" />
      <path d="M5.5 14L6.8 12h3.2V9.5a.5.5 0 0 1 .5-.5H12l1-1.5h5.5a.5.5 0 0 1 .5.5V12h3.2l1.3 2H5.5Z" />
      <path d="M14 6.5V5a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5h-3Z" opacity=".88" />
    </svg>
  );
}

export function IconChevronLeft({ size = 16, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z" />
    </svg>
  );
}

export function IconChevronRight({ size = 16, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
    </svg>
  );
}

export function IconSearch({ size = 15, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
    </svg>
  );
}

/** Pulse / heartbeat — source health dashboard */
export function IconHealth({ size = 18, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M12 21.593c-5.63-5.539-11-10.297-11-14.402C1 4.03 3.03 2 5.993 2c1.926 0 3.792 1.018 5.007 2.58C12.214 3.018 14.08 2 16.007 2 18.97 2 21 4.03 21 7.191c0 4.105-5.37 8.863-11 14.402z" opacity=".2"/>
      <path d="M2 11h4l2-4 3 8 2-5 2 3 1-2h6" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  );
}

/** Envelope — email notifications */
export function IconMail({ size = 18, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z" />
    </svg>
  );
}

/** Expand / backdrop — immersive map behind UI */
export function IconImmersiveMap({ size = 18, className }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"
      width={size} height={size} aria-hidden className={className}>
      <path d="M9 3H5a2 2 0 0 0-2 2v4h2V5h4V3zm6 0h4a2 2 0 0 1 2 2v4h-2V5h-4V3zM5 15v4h4v2H5a2 2 0 0 1-2-2v-4h2zm16 0v4a2 2 0 0 1-2 2h-4v-2h4v-4h2z" />
    </svg>
  );
}
