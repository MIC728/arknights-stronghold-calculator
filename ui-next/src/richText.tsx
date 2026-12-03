/**
 * 把客户端游戏内描述富文本转成 React 节点。
 *
 * 客户端 `effectDesc` 的标记是成对的 `<标签>内容</>`（结尾统一 `</>`），**允许嵌套**，
 * 例如 `<@ba.rem>…对敌人产生一次<$ba.attract>诱导</>，持续<@ba.vup>3</>秒</>`。
 *
 * 标签含义（只映射样式，不改任何文字，所以与游戏内文本逐字一致）：
 *   `<@ba.vup>` / `<@ba.acrem>`  增益数值，金色
 *   `<@ba.vdown>`                负面数值，红色
 *   `<@ba.rem>`                  备注，灰字
 *   `<$ba.xxx>`                  状态关键词（晕眩/冻结/战栗…），按状态着色
 *   其余 `<@ba.xxx>`             去标签保留文字
 */
import type { ReactNode } from 'react';

/** `<@标签>` 的样式 class；未列出的标签只去标签不加样式。 */
const AT_CLASS: Record<string, string> = {
  'ba.vup': 'rich-up',
  'ba.acrem': 'rich-up',
  'ba.vdown': 'rich-down',
  'ba.rem': 'rich-rem',
};

/** `<$标签>` 状态关键词的着色 class。 */
const STATUS_CLASS: Record<string, string> = {
  'ba.stun': 'stun',
  'ba.frozen': 'frozen',
  'ba.cold': 'cold',
  'ba.palsy': 'palsy',
  'ba.fear': 'fear',
  'ba.tremble': 'tremble',
  'ba.shield': 'shield',
  'ba.attract': 'attract',
  'ba.invisible': 'invisible',
  'ba.weaknessatk': 'weakness',
  'ba.dt.burning2': 'burning',
};

interface Frame { cls: string; children: ReactNode[]; key: number }

const TOKEN = /<(?:([@$])([a-z0-9.]+)|\/(?:>)?)>/gi;

/** 把 `\n` 转成 <br />，与游戏内换行一致。 */
function pushText(target: ReactNode[], text: string, cls: string, nextKey: () => number) {
  if (!text) return;
  text.split('\n').forEach((line, i) => {
    if (i > 0) target.push(<br key={`br${nextKey()}`} />);
    if (!line) return;
    target.push(cls ? <span key={nextKey()} className={cls}>{line}</span> : line);
  });
}

export function renderRichText(raw: string): ReactNode {
  let key = 0;
  const nextKey = () => key++;
  const root: Frame = { cls: '', children: [], key: 0 };
  // 栈式解析：遇到开标签压栈，遇到 `</>` 出栈。这样嵌套标签也能正确闭合。
  const stack: Frame[] = [root];
  let cursor = 0;
  TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(raw)) !== null) {
    const [, marker, tag] = match;
    const before = raw.slice(cursor, match.index);
    pushText(stack.at(-1)!.children, before, '', nextKey);
    cursor = match.index + match[0].length;
    if (!marker) {
      // `</>` 闭合当前层
      if (stack.length > 1) {
        const frame = stack.pop()!;
        const node = frame.cls
          ? <span key={nextKey()} className={frame.cls}>{frame.children}</span>
          : <>{frame.children}</>;
        stack.at(-1)!.children.push(node);
      }
      continue;
    }
    const cls = marker === '$'
      ? `rich-status rich-status-${STATUS_CLASS[tag!] ?? 'generic'}`
      : AT_CLASS[tag!] ?? '';
    stack.push({ cls, children: [], key: nextKey() });
  }
  pushText(stack.at(-1)!.children, raw.slice(cursor), '', nextKey);
  // 未闭合的残留层（异常数据）也要收回来，保证不丢字
  while (stack.length > 1) {
    const frame = stack.pop()!;
    const node = frame.cls
      ? <span key={nextKey()} className={frame.cls}>{frame.children}</span>
      : <>{frame.children}</>;
    stack.at(-1)!.children.push(node);
  }
  return root.children;
}

/** 纯文本版本（去标记、换行转空格），用于 title / aria-label。 */
export const stripRichText = (raw: string): string =>
  raw.replace(/<[^>]+>/g, '').replace(/\n/g, ' ');
