import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { AppIcon } from './AppIcon';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function inlineHtml(source: string): string {
  const protectedUrlEquals = '\uE000';
  const safeSource = source.replace(/(!?\[[^\]]*\]\()([^\s)]+)(\))/g, (_match, opening: string, url: string, closing: string) => `${opening}${url.replace(/=/g, protectedUrlEquals)}${closing}`);
  const token = /(!\[[^\]]*\]\([^\s)]+\)|\[[^\]]+\]\([^\s)]+\)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|==[^=]+==|\*[^*]+\*|_[^_]+_)/g;
  const restoreUrlEquals = (url: string) => url.replaceAll(protectedUrlEquals, '=');
  return safeSource.split(token).map((part) => {
    if (!part) return '';
    const image = /^!\[([^\]]*)\]\(([^\s)]+)\)$/.exec(part);
    if (image) {
      const src = restoreUrlEquals(image[2]!);
      return /^(https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(src) ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(image[1]!)}" loading="lazy">` : escapeHtml(image[1] || src);
    }
    const link = /^\[([^\]]+)\]\(([^\s)]+)\)$/.exec(part);
    if (link) {
      const href = restoreUrlEquals(link[2]!);
      return /^(https?:|mailto:|(?:softly-forward|flow):\/\/notes\/)/i.test(href) ? `<a href="${escapeHtml(href)}">${inlineHtml(link[1]!)}</a>` : escapeHtml(link[1]!);
    }
    if (part.startsWith('`')) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    if (part.startsWith('**') || part.startsWith('__')) return `<strong>${inlineHtml(part.slice(2, -2))}</strong>`;
    if (part.startsWith('~~')) return `<del>${inlineHtml(part.slice(2, -2))}</del>`;
    if (part.startsWith('==')) return `<mark>${inlineHtml(part.slice(2, -2))}</mark>`;
    if (part.startsWith('*') || part.startsWith('_')) return `<em>${inlineHtml(part.slice(1, -1))}</em>`;
    return escapeHtml(part);
  }).join('');
}

function editableMarkdownHtml(value: string): string {
  const lines = value.split(/\r?\n/);
  const html: string[] = [];
  let paragraph: string[] = [];
  let list: Array<{ text: string; checked?: boolean }> = [];
  let ordered = false;
  let quote: string[] = [];
  let code: string[] | undefined;
  let codeLanguage = '';
  const flushParagraph = () => { if (paragraph.length) html.push(`<p>${paragraph.map(inlineHtml).join('<br>')}</p>`); paragraph = []; };
  const flushList = () => {
    if (list.length) html.push(`<${ordered ? 'ol' : 'ul'}>${list.map((item) => `<li>${item.checked === undefined ? '' : `<input type="checkbox" disabled${item.checked ? ' checked' : ''}>`}${inlineHtml(item.text)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
    list = [];
  };
  const flushQuote = () => { if (quote.length) html.push(`<blockquote>${quote.map((line) => `<p>${inlineHtml(line)}</p>`).join('')}</blockquote>`); quote = []; };
  const flushText = () => { flushParagraph(); flushList(); flushQuote(); };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      if (code) { html.push(`<pre><code${codeLanguage ? ` class="language-${escapeHtml(codeLanguage)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`); code = undefined; codeLanguage = ''; }
      else { flushText(); code = []; codeLanguage = fence[1] ?? ''; }
      continue;
    }
    if (code) { code.push(line); continue; }
    if (!line.trim()) { flushText(); continue; }
    if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) { flushText(); html.push('<hr>'); continue; }
    const nextLine = lines[index + 1] ?? '';
    if (line.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(nextLine)) {
      flushText();
      const parseRow = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const headings = parseRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim()) rows.push(parseRow(lines[index++]!));
      index -= 1;
      html.push(`<table><thead><tr>${headings.map((cell) => `<th>${inlineHtml(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${headings.map((_, cellIndex) => `<td>${inlineHtml(row[cellIndex] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) { flushText(); const level = heading[1]!.length; html.push(`<h${level}>${inlineHtml(heading[2]!)}</h${level}>`); continue; }
    const quoteLine = /^\s*>\s?(.*)$/.exec(line);
    if (quoteLine) { flushParagraph(); flushList(); quote.push(quoteLine[1]!); continue; }
    flushQuote();
    const item = /^\s*(?:([-*])|(?:\d+\.))\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (item) {
      flushParagraph();
      const isOrdered = !item[1];
      if (list.length && ordered !== isOrdered) flushList();
      ordered = isOrdered;
      list.push({ text: item[3]!, ...(item[2] ? { checked: item[2].toLowerCase() === 'x' } : {}) });
      continue;
    }
    flushList(); paragraph.push(line);
  }
  flushText();
  if (code) html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  return html.join('');
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+.!|>~-])/g, '\\$1');
}

function childrenMarkdown(node: Node): string {
  return Array.from(node.childNodes).map(serializeMarkdownNode).join('');
}

function serializeMarkdownNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeMarkdown(node.textContent ?? '');
  if (!(node instanceof HTMLElement)) return '';
  const tag = node.tagName.toLowerCase();
  const content = childrenMarkdown(node);
  if (tag === 'br') return '\n';
  if (tag === 'strong' || tag === 'b') return content ? `**${content}**` : '';
  if (tag === 'em' || tag === 'i') return content ? `_${content}_` : '';
  if (tag === 's' || tag === 'del' || tag === 'strike') return content ? `~~${content}~~` : '';
  if (tag === 'mark') return content ? `==${content}==` : '';
  if (tag === 'span' || tag === 'font') {
    let formatted = content;
    if (node.style.textDecorationLine.includes('line-through') || node.style.textDecoration.includes('line-through')) formatted = `~~${formatted}~~`;
    if (node.style.fontWeight === 'bold' || Number.parseInt(node.style.fontWeight, 10) >= 600) formatted = `**${formatted}**`;
    if (node.style.fontStyle === 'italic') formatted = `_${formatted}_`;
    if (node.style.backgroundColor && node.style.backgroundColor !== 'transparent') formatted = `==${formatted}==`;
    return formatted;
  }
  if (tag === 'code' && node.parentElement?.tagName.toLowerCase() !== 'pre') return `\`${node.textContent ?? ''}\``;
  if (tag === 'a') {
    const href = node.getAttribute('href') ?? '';
    return !content ? '' : /^(https?:|mailto:|(?:softly-forward|flow):\/\/notes\/)/i.test(href) ? `[${content}](${href})` : content;
  }
  if (tag === 'img') {
    const src = node.getAttribute('src') ?? '';
    const alt = node.getAttribute('alt') ?? '';
    return /^(https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(src) ? `![${alt}](${src})` : alt;
  }
  if (tag === 'p') return `${content.trim()}\n\n`;
  if (/^h[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${content.trim()}\n\n`;
  if (tag === 'blockquote') return `${content.trim().split('\n').map((line) => line ? `> ${line}` : '>').join('\n')}\n\n`;
  if (tag === 'ul' || tag === 'ol') {
    const rows = Array.from(node.children).filter((child) => child.tagName.toLowerCase() === 'li').map((child, index) => {
      const checkbox = child.querySelector('input[type="checkbox"]');
      const text = Array.from(child.childNodes).filter((part) => !(part instanceof HTMLInputElement)).map(serializeMarkdownNode).join('').trim();
      const prefix = checkbox ? `- [${(checkbox as HTMLInputElement).checked ? 'x' : ' '}] ` : tag === 'ol' ? `${index + 1}. ` : '- ';
      return `${prefix}${text}`;
    });
    return `${rows.join('\n')}\n\n`;
  }
  if (tag === 'li') return `${content.trim()}\n`;
  if (tag === 'pre') {
    const code = node.querySelector('code');
    const language = code?.className.match(/language-([\w+-]+)/)?.[1] ?? '';
    return `\`\`\`${language}\n${(code?.textContent ?? node.textContent ?? '').replace(/\n+$/, '')}\n\`\`\`\n\n`;
  }
  if (tag === 'hr') return '\n---\n\n';
  if (tag === 'table') {
    const rows = Array.from(node.querySelectorAll('tr')).map((row) => Array.from(row.children).map((cell) => childrenMarkdown(cell).trim()));
    if (!rows.length) return '';
    const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const [head, ...body] = rows;
    return `${line(head!)}\n${line(head!.map(() => '---'))}\n${body.map(line).join('\n')}\n\n`;
  }
  if (tag === 'div' || tag === 'section' || tag === 'article') return `${content.trim()}\n\n`;
  return content;
}

function italicAncestor(node: Node, editor: HTMLElement): HTMLElement | null {
  let element = node instanceof HTMLElement ? node : node.parentElement;
  while (element && element !== editor) {
    if (element.matches('em, i') || element.style.fontStyle === 'italic') return element;
    element = element.parentElement;
  }
  return null;
}

function removeItalicFormatting(root: DocumentFragment) {
  root.querySelectorAll<HTMLElement>('em, i, span[style]').forEach((element) => {
    if (!element.matches('em, i') && element.style.fontStyle !== 'italic') return;
    element.replaceWith(...Array.from(element.childNodes));
  });
}

/** Apply italic to the current selection in a contenteditable editor. */
export function toggleEditorItalic(editor: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return;

  // At a caret, let the browser keep the italic state for text typed next.
  if (range.collapsed) {
    document.execCommand('italic', false);
    return;
  }

  const startItalic = italicAncestor(range.startContainer, editor);
  const endItalic = italicAncestor(range.endContainer, editor);
  const removeItalic = Boolean(startItalic && startItalic === endItalic);
  const endMarker = document.createComment('italic-selection-end');
  const start = range.cloneRange();
  start.collapse(true);
  const end = range.cloneRange();
  end.collapse(false);
  end.insertNode(endMarker);
  const startMarker = document.createComment('italic-selection-start');
  start.insertNode(startMarker);

  const selected = document.createRange();
  selected.setStartAfter(startMarker);
  selected.setEndBefore(endMarker);
  const fragment = selected.extractContents();
  if (removeItalic) removeItalicFormatting(fragment);

  const insertion = document.createRange();
  insertion.setStartAfter(startMarker);
  insertion.collapse(true);
  let firstInserted: Node | null;
  let lastInserted: Node | null;
  if (removeItalic) {
    firstInserted = fragment.firstChild;
    lastInserted = fragment.lastChild;
    insertion.insertNode(fragment);
  } else {
    const emphasis = document.createElement('em');
    emphasis.append(fragment);
    firstInserted = emphasis;
    lastInserted = emphasis;
    insertion.insertNode(emphasis);
  }

  if (firstInserted && lastInserted) {
    const nextSelection = document.createRange();
    nextSelection.setStartBefore(firstInserted);
    nextSelection.setEndAfter(lastInserted);
    selection.removeAllRanges();
    selection.addRange(nextSelection);
  }
  startMarker.remove();
  endMarker.remove();
}

export function markdownFromEditorHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  return childrenMarkdown(parsed.body).replace(/\n{3,}/g, '\n\n').trimEnd();
}

export function RichMarkdownEditor({
  value,
  onChange,
  editorRef,
  id = 'note-markdown',
  ariaLabel = 'Note content',
  placeholder = 'Write something down…',
  onKeyDown,
  onFocus,
  onBlur,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  editorRef: RefObject<HTMLDivElement | null>;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  disabled?: boolean;
}) {
  const lastEmittedValue = useRef<string | null>(null);

  useLayoutEffect(() => {
    const element = editorRef.current;
    if (!element) return;
    if (lastEmittedValue.current === value) {
      lastEmittedValue.current = null;
      return;
    }
    if (!value) {
      element.innerHTML = '';
      return;
    }
    element.innerHTML = editableMarkdownHtml(value);
  }, [value, editorRef]);

  return <div
    ref={editorRef}
    id={id}
    className="note-markdown-input rich-markdown-input markdown-preview"
    role="textbox"
    aria-label={ariaLabel}
    aria-multiline="true"
    contentEditable={!disabled}
    aria-readonly={disabled}
    suppressContentEditableWarning
    data-placeholder={placeholder}
    onFocus={onFocus}
    onBlur={onBlur}
    onKeyDown={onKeyDown}
    onInput={(event) => {
      const next = markdownFromEditorHtml(event.currentTarget.innerHTML);
      lastEmittedValue.current = next;
      onChange(next);
    }}
    onPaste={(event) => {
      event.preventDefault();
      const text = event.clipboardData.getData('text/plain');
      document.execCommand('insertText', false, text);
      const element = editorRef.current;
      if (!element) return;
      const next = markdownFromEditorHtml(element.innerHTML);
      lastEmittedValue.current = next;
      onChange(next);
    }}
    onClick={(event) => {
      if ((event.target as HTMLElement).closest('a')) event.preventDefault();
    }}
  />;
}

type JournalFormat = 'bold' | 'italic' | 'strikeThrough' | 'heading' | 'insertUnorderedList' | 'quote' | 'link' | 'image' | 'table' | 'code' | 'divider';

export function RichMarkdownToolbar({ editorRef, label = 'Journal formatting', compact = false }: {
  editorRef: RefObject<HTMLDivElement | null>;
  label?: string;
  compact?: boolean;
}) {
  const savedSelection = useRef<Range | null>(null);

  function format(command: JournalFormat) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection();
    const range = savedSelection.current;
    if (selection && range && editor.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    if (command === 'heading') document.execCommand('formatBlock', false, 'H2');
    else if (command === 'quote') document.execCommand('formatBlock', false, 'BLOCKQUOTE');
    else if (command === 'code') document.execCommand('formatBlock', false, 'PRE');
    else if (command === 'link') {
      const href = window.prompt('Link URL', 'https://')?.trim();
      if (!href) return;
      document.execCommand('createLink', false, href);
    } else if (command === 'image') {
      const src = window.prompt('Image URL', 'https://')?.trim();
      if (!src) return;
      document.execCommand('insertImage', false, src);
    } else if (command === 'table') {
      document.execCommand('insertHTML', false, '<table><thead><tr><th>Column 1</th><th>Column 2</th></tr></thead><tbody><tr><td>Value</td><td>Value</td></tr></tbody></table><p><br></p>');
    } else if (command === 'divider') document.execCommand('insertHorizontalRule', false);
    else if (command === 'italic') toggleEditorItalic(editor);
    else document.execCommand(command, false);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const actions: Array<{ command: JournalFormat; label: string; icon: ReactNode }> = [
    { command: 'bold', label: 'Bold', icon: <strong>B</strong> }, { command: 'italic', label: 'Italic', icon: <em>I</em> },
    { command: 'strikeThrough', label: 'Strikethrough', icon: <s>S</s> }, { command: 'heading', label: 'Heading', icon: <strong>H</strong> },
    { command: 'insertUnorderedList', label: 'Bulleted list', icon: <AppIcon name="list" size={16} /> }, { command: 'link', label: 'Link', icon: <AppIcon name="link" size={16} /> },
    { command: 'image', label: 'Image', icon: <AppIcon name="image" size={16} /> }, { command: 'table', label: 'Table', icon: <AppIcon name="table" size={16} /> },
    { command: 'quote', label: 'Quote', icon: <AppIcon name="quote" size={16} /> }, { command: 'code', label: 'Code block', icon: <AppIcon name="code" size={16} /> },
    { command: 'divider', label: 'Divider', icon: <AppIcon name="divider" size={16} /> },
  ];
  const visibleActions = compact ? actions.filter(({ command }) => ['bold', 'italic', 'heading', 'insertUnorderedList'].includes(command)) : actions;
  return <div className={`journal-format-tools${compact ? ' is-compact' : ''}`} role="toolbar" aria-label={label}>
    {visibleActions.map(({ command, label: actionLabel, icon }) => <button key={command} type="button" title={actionLabel} aria-label={actionLabel} onMouseDown={(event) => {
      event.preventDefault();
      const editor = editorRef.current;
      const selection = window.getSelection();
      if (editor && selection?.rangeCount && selection.anchorNode && selection.focusNode
        && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
        savedSelection.current = selection.getRangeAt(0).cloneRange();
      }
    }} onClick={() => format(command)}>
      {icon}
    </button>)}
  </div>;
}
