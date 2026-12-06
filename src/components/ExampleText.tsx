import { splitExample, plainExample } from '../lib/example';

/** 例文を表示する。blank なら対象語を空所に、そうでなければ強調表示。 */
export function ExampleText({ text, blank = false }: { text: string; blank?: boolean }) {
  const parts = splitExample(text);
  if (!parts) return <span>{plainExample(text)}</span>;
  return (
    <span>
      {plainExample(parts.before)}
      {blank ? <span className="blank">＿＿＿＿</span> : <strong className="target">{parts.target}</strong>}
      {plainExample(parts.after)}
    </span>
  );
}
