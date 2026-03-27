/**
 * Vendor-prefix declaration for Safari / older Chrome.
 * The standard `SpeechRecognition` (without prefix) is already included in
 * TypeScript's lib.dom.d.ts; this file only adds the webkit variant so we can
 * reference `window.webkitSpeechRecognition` without resorting to `any`.
 */
interface Window {
  webkitSpeechRecognition: typeof SpeechRecognition;
}
