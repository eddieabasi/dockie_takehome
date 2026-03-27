/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface SpeechRecognitionEvent extends Event {
  readonly results: {
    [k: number]: { [k: number]: { transcript: string } };
    length: number;
  };
}

interface Window {
  SpeechRecognition?: { new (): SpeechRecognitionCompat };
  webkitSpeechRecognition?: { new (): SpeechRecognitionCompat };
}

interface SpeechRecognitionCompat {
  lang: string;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  start(): void;
}
