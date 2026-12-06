import { splitExample, plainExample } from '../lib/example';

/** 例文を表示する。blank なら対象語を空所に、そうでなければ強調表示。 */
/** mask なら対象語のつづりを伏せる（発音のみ。空所の穴埋めとは見た目を分ける） */
export function ExampleText({ text, blank = false, mask = false }: { text: string; blank?: boolean; mask?: boolean }) {
  const parts = splitExample(text);
  if (!parts) return <span>{plainExample(text)}</span>;
  return (
    <span>
      {plainExample(parts.before)}
      {blank ? (
        <span className="blank">＿＿＿＿</span>
      ) : mask ? (
        <span className="masked" aria-label="（発音のみ）">♪♪♪</span>
      ) : (
        <strong className="target">{parts.target}</strong>
      )}
      {plainExample(parts.after)}
    </span>
  );
}
