import { speak, speechSupported } from '../lib/speech';

/** 読み上げボタン。音声合成が使えない環境では表示しない */
export function SpeakButton({ text, rate, label }: { text: string | undefined; rate: number; label: string }) {
  if (!text || !speechSupported()) return null;
  return (
    <button
      type="button"
      className="speak-btn"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        speak(text, rate);
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
        <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
      </svg>
    </button>
  );
}
