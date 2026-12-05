import { Fragment, type ReactNode } from 'react';

function safeUrl(value: string): boolean {
  return /^(https?:|mailto:)/i.test(value);
}

function inlineMarkdown(source: string): ReactNode[] {
  const token = /(!\[[^\]]*\]\([^\s)]+\)|\[[^\]]+\]\([^\s)]+\)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|==[^=]+==|\*[^*]+\*|_[^_]+_)/g;
  return source.split(token).map((part, index) => {
    if (!part) return null;
    const image = /^!\[([^\]]*)\]\(([^\s)]+)\)$/.exec(part);
    if (image) {
      const src = image[2]!;
      return /^https:\/\//i.test(src) || /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)
        ? <img key={index} src={src} alt={image[1]!} loading="lazy" referrerPolicy="no-referrer" />
        : <Fragment key={index}>{image[1] || src}</Fragment>;
    }
    const link = /^\[([^\]]+)\]\(([^\s)]+)\)$/.exec(part);
    if (link) {
      const href = link[2]!;
      const noteLink = /^(?:softly-forward|flow):\/\/notes\/([^/?#]+)$/i.exec(href);
      if (noteLink) return <a key={index} href={href} onClick={(event) => { event.preventDefault(); window.dispatchEvent(new CustomEvent('softly-forward:open-note', { detail: noteLink[1] })); }}>{link[1]}</a>;
      return safeUrl(href) ? <a key={index} href={href} target="_blank" rel="noreferrer">{link[1]}</a> : <Fragment key={index}>{link[1]}</Fragment>;
    }
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') || part.startsWith('__')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('~~')) return <del key={index}>{part.slice(2, -2)}</del>;
    if (part.startsWith('==')) return <mark key={index}>{part.slice(2, -2)}</mark>;
    if (part.startsWith('*') || part.startsWith('_')) return <em key={index}>{part.slice(1, -1)}</em>;
    return <Fragment key={index}>{part}</Fragment>;
  });
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function isTableDivider(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

export function MarkdownPreview({ value, empty = 'No notes yet.' }: { value: string; empty?: string }) {
  const lines = value.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: Array<{ text: string; checked?: boolean }> = [];
  let orderedList = false;
  let quote: string[] = [];
  let code: string[] | undefined;
  let codeLanguage = '';

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(<p key={`paragraph-${blocks.length}`}>{paragraph.map((line, index) => <Fragment key={index}>{index > 0 && <br />}{inlineMarkdown(line)}</Fragment>)}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    const rows = list.map(({ text, checked }, index) => <li key={index}>{checked === undefined ? inlineMarkdown(text) : <label><input type="checkbox" checked={checked} disabled readOnly />{inlineMarkdown(text)}</label>}</li>);
    blocks.push(orderedList ? <ol key={`list-${blocks.length}`}>{rows}</ol> : <ul key={`list-${blocks.length}`}>{rows}</ul>);
    list = [];
  };
  const flushQuote = () => {
    if (!quote.length) return;
    blocks.push(<blockquote key={`quote-${blocks.length}`}>{quote.map((line, index) => <p key={index}>{inlineMarkdown(line)}</p>)}</blockquote>);
    quote = [];
  };
  const flushTextBlocks = () => { flushParagraph(); flushList(); flushQuote(); };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      if (code) {
        blocks.push(<pre key={`code-${blocks.length}`}><code className={codeLanguage ? `language-${codeLanguage}` : undefined}>{code.join('\n')}</code></pre>);
        code = undefined; codeLanguage = '';
      } else {
        flushTextBlocks(); code = []; codeLanguage = fence[1] ?? '';
      }
      continue;
    }
    if (code) { code.push(line); continue; }
    if (!line.trim()) { flushTextBlocks(); continue; }

    if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) { flushTextBlocks(); blocks.push(<hr key={`rule-${blocks.length}`} />); continue; }
    const nextLine = lines[index + 1] ?? '';
    if (line.includes('|') && isTableDivider(nextLine)) {
      flushTextBlocks();
      const headers = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim()) rows.push(splitTableRow(lines[index++]!));
      index -= 1;
      blocks.push(<div className="markdown-table-scroll" key={`table-${blocks.length}`}><table><thead><tr>{headers.map((cell, cellIndex) => <th key={cellIndex}>{inlineMarkdown(cell)}</th>)}</tr></thead><tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, cellIndex) => <td key={cellIndex}>{inlineMarkdown(row[cellIndex] ?? '')}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flushTextBlocks();
      const content = inlineMarkdown(heading[2]!);
      const key = `heading-${blocks.length}`;
      const level = heading[1]!.length;
      blocks.push(level === 1 ? <h2 key={key}>{content}</h2> : level === 2 ? <h3 key={key}>{content}</h3> : level === 3 ? <h4 key={key}>{content}</h4> : <h5 key={key}>{content}</h5>);
      continue;
    }

    const quoteLine = /^\s*>\s?(.*)$/.exec(line);
    if (quoteLine) { flushParagraph(); flushList(); quote.push(quoteLine[1]!); continue; }
    flushQuote();

    const item = /^\s*(?:([-*])|(?:\d+\.))\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (item) {
      flushParagraph();
      const isOrdered = !item[1];
      if (list.length && orderedList !== isOrdered) flushList();
      orderedList = isOrdered;
      list.push({ text: item[3]!, ...(item[2] ? { checked: item[2].toLowerCase() === 'x' } : {}) });
      continue;
    }
    flushList(); paragraph.push(line);
  }

  flushTextBlocks();
  if (code) blocks.push(<pre key={`code-${blocks.length}`}><code className={codeLanguage ? `language-${codeLanguage}` : undefined}>{code.join('\n')}</code></pre>);
  return <div className="markdown-preview">{blocks.length ? blocks : <p className="muted">{empty}</p>}</div>;
}

export function MarkdownEditor({ value, onChange, label, placeholder = 'Write notes in Markdown…' }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
}) {
  return <div className="markdown-editor">
    <label>{label}<textarea value={value} onChange={(event) => onChange(event.target.value)} maxLength={4000} rows={5} placeholder={placeholder} /></label>
    <details><summary>Preview</summary><MarkdownPreview value={value} /></details>
  </div>;
}
