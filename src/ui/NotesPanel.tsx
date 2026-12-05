import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Note, Notebook } from '../data/domain';
import { notesRepository, notebooksRepository } from '../data/repositories';
import { MarkdownPreview } from './MarkdownEditor';
import { RichMarkdownEditor, toggleEditorItalic } from './RichMarkdownEditor';
import { AppIcon } from './AppIcon';
import { SidebarResizeHandle } from './SidebarResizeHandle';

type Props = {
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
  searchQuery?: string;
  pinnedOnly?: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  onSidebarWidthChange: (width: number) => void;
  onToggleSidebar: () => void;
};
type NoteFontSize = 'small' | 'normal' | 'large';
const notebookStorageKey = 'softly-forward-notes-notebook';
const noteStorageKey = 'softly-forward-notes-selected-note';
const fontStorageKey = 'softly-forward-notes-font-size';
const tagFilterStorageKey = 'softly-forward-notes-tag-filters';
const listOptionsStorageKey = 'softly-forward-notes-list-options';

type NoteSort = 'title' | 'created' | 'updated' | 'attached';
type NoteListOptions = { showPreview: boolean; showTimestamp: boolean; showTags: boolean; timestamp: 'created' | 'updated'; templatesOnly: boolean; tagsUsing: 'and' | 'or' };

function readTagFilters(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(tagFilterStorageKey) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

function readListOptions(): NoteListOptions {
  const defaults: NoteListOptions = { showPreview: false, showTimestamp: false, showTags: true, timestamp: 'updated', templatesOnly: false, tagsUsing: 'or' };
  try {
    const value = JSON.parse(window.localStorage.getItem(listOptionsStorageKey) ?? '{}') as Partial<NoteListOptions>;
    return {
      showPreview: value.showPreview ?? defaults.showPreview,
      showTimestamp: value.showTimestamp ?? defaults.showTimestamp,
      showTags: value.showTags ?? defaults.showTags,
      timestamp: value.timestamp === 'created' ? 'created' : 'updated',
      templatesOnly: value.templatesOnly ?? defaults.templatesOnly,
      tagsUsing: value.tagsUsing === 'and' ? 'and' : 'or',
    };
  } catch { return defaults; }
}

function displayDate(value: string): string {
  const date = new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim().replace(/^#+/, '').slice(0, 40)).filter(Boolean))];
}

async function copyToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('Softly Forward could not access the clipboard.');
}

export function NotesPanel({ onError, onNotice, searchQuery = '', pinnedOnly = false, sidebarCollapsed, sidebarWidth, onSidebarWidthChange, onToggleSidebar }: Props) {
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedNotebookId, setSelectedNotebookId] = useState(() => window.localStorage.getItem(notebookStorageKey) ?? '');
  const [selectedNoteId, setSelectedNoteId] = useState(() => window.localStorage.getItem(noteStorageKey) ?? '');
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [pinned, setPinned] = useState(false);
  const [isTemplate, setIsTemplate] = useState(false);
  const [localDate, setLocalDate] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notebookDraft, setNotebookDraft] = useState('');
  const [newNotebookOpen, setNewNotebookOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>(readTagFilters);
  const [sortBy, setSortBy] = useState<NoteSort>('title');
  const [listOptions, setListOptions] = useState<NoteListOptions>(readListOptions);
  const [fontSize, setFontSize] = useState<NoteFontSize>(() => {
    const saved = window.localStorage.getItem(fontStorageKey);
    return saved === 'small' || saved === 'large' ? saved : 'normal';
  });
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [fullscreen, setFullscreen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [movePickerOpen, setMovePickerOpen] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [formatMenuOpen, setFormatMenuOpen] = useState<'basic' | 'heading' | 'list' | 'more' | null>(null);
  const [insertPopover, setInsertPopover] = useState<'link' | 'image' | null>(null);
  const [linkDraft, setLinkDraft] = useState('');
  const [imageDraft, setImageDraft] = useState('');
  const [imageAltDraft, setImageAltDraft] = useState('');
  const [insertError, setInsertError] = useState('');
  const [editorFocused, setEditorFocused] = useState(false);
  const [noteSearchOpen, setNoteSearchOpen] = useState(false);
  const [noteSearchQuery, setNoteSearchQuery] = useState('');
  const [actionHost, setActionHost] = useState<HTMLElement | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const createNoteRef = useRef<() => void>(() => undefined);
  const saveTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef<Promise<void> | null>(null);
  const noteSearchRef = useRef<HTMLInputElement>(null);
  const editorSelectionRef = useRef<Range | null>(null);

  function captureEditorSelection() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) editorSelectionRef.current = range.cloneRange();
  }

  function restoreEditorSelection(editor: HTMLDivElement) {
    const saved = editorSelectionRef.current;
    if (!saved || !editor.contains(saved.commonAncestorContainer)) return null;
    const selection = window.getSelection();
    if (!selection) return null;
    selection.removeAllRanges();
    selection.addRange(saved);
    return selection.getRangeAt(0);
  }

  async function refresh(keepSelection = true) {
    const [nextNotebooks, nextNotes] = await Promise.all([notebooksRepository.list(), notesRepository.list()]);
    nextNotebooks.sort((left, right) => left.name.localeCompare(right.name));
    nextNotes.sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) || right.updatedAt.localeCompare(left.updatedAt));
    setNotebooks(nextNotebooks);
    setNotes(nextNotes);
    setSelectedNotebookId((current) => keepSelection && nextNotebooks.some((item) => item.id === current) ? current : '');
    setSelectedNoteId((current) => keepSelection && nextNotes.some((item) => item.id === current) ? current : nextNotes[0]?.id ?? '');
    setLoading(false);
    window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
  }

  useEffect(() => {
    void refresh(true).catch((error: unknown) => { setLoading(false); onError(error); });
    const create = () => createNoteRef.current();
    window.addEventListener('softly-forward:notes-new', create);
    return () => window.removeEventListener('softly-forward:notes-new', create);
  }, []);

  useEffect(() => {
    const rememberSelection = () => captureEditorSelection();
    document.addEventListener('selectionchange', rememberSelection);
    return () => document.removeEventListener('selectionchange', rememberSelection);
  }, [selectedNoteId, editorMode]);

  useEffect(() => {
    const openNote = async (event: Event) => {
      const noteId = (event as CustomEvent<string>).detail;
      if (!notes.some((note) => note.id === noteId) || noteId === selectedNoteId) return;
      if (!await persistCurrentNote()) return;
      setSelectedNotebookId('');
      setSelectedNoteId(noteId);
      setEditorMode('edit');
    };
    window.addEventListener('softly-forward:open-note', openNote);
    return () => window.removeEventListener('softly-forward:open-note', openNote);
  }, [notes, selectedNoteId]);

  useEffect(() => {
    const openNotebook = (event: Event) => {
      const notebookId = (event as CustomEvent<string>).detail;
      if (typeof notebookId === 'string' && notebooks.some((notebook) => notebook.id === notebookId)) void selectNotebook(notebookId);
    };
    const createNotebook = () => {
      if (window.matchMedia('(max-width:620px)').matches) return;
      setNewNotebookOpen(true);
      window.setTimeout(() => document.getElementById('new-notebook-name')?.focus(), 0);
    };
    window.addEventListener('softly-forward:select-notebook', openNotebook);
    window.addEventListener('softly-forward:notes-new-notebook', createNotebook);
    return () => {
      window.removeEventListener('softly-forward:select-notebook', openNotebook);
      window.removeEventListener('softly-forward:notes-new-notebook', createNotebook);
    };
  }, [notebooks, notes, selectedNoteId, selectedNotebookId, dirty, title, markdown, tags, pinned, isTemplate, localDate]);

  useEffect(() => {
    window.localStorage.setItem(notebookStorageKey, selectedNotebookId);
    window.dispatchEvent(new CustomEvent('softly-forward:notes-selection-changed', { detail: { notebookId: selectedNotebookId, noteId: selectedNoteId } }));
  }, [selectedNotebookId, selectedNoteId]);
  useEffect(() => { window.localStorage.setItem(noteStorageKey, selectedNoteId); }, [selectedNoteId]);
  useEffect(() => { window.localStorage.setItem(fontStorageKey, fontSize); }, [fontSize]);
  useEffect(() => { window.localStorage.setItem(tagFilterStorageKey, JSON.stringify(selectedTags)); }, [selectedTags]);
  useEffect(() => { window.localStorage.setItem(listOptionsStorageKey, JSON.stringify(listOptions)); }, [listOptions]);
  useEffect(() => { setActionHost(document.getElementById('softly-forward-tab-actions')); }, []);

  const selectedNote = notes.find((note) => note.id === selectedNoteId);
  const emptyPinnedView = pinnedOnly && notes.length > 0 && !notes.some((note) => note.pinned);
  const templates = useMemo(() => notes.filter((note) => note.isTemplate), [notes]);
  const availableTags = useMemo(() => [...new Set(notes
    .filter((note) => !selectedNotebookId || note.notebookId === selectedNotebookId)
    .flatMap((note) => note.tags ?? []))].sort((left, right) => left.localeCompare(right)), [notes, selectedNotebookId]);
  const visibleNotes = useMemo(() => notes.filter((note) => {
    if ((selectedNotebookId && note.notebookId !== selectedNotebookId) || (pinnedOnly && !note.pinned)) return false;
    if (selectedTags.length) {
      const noteTags = note.tags ?? [];
      const matchesTags = listOptions.tagsUsing === 'and'
        ? selectedTags.every((tag) => noteTags.includes(tag))
        : selectedTags.some((tag) => noteTags.includes(tag));
      if (!matchesTags) return false;
    }
    if (listOptions.templatesOnly && !note.isTemplate) return false;
    const query = searchQuery.trim().toLocaleLowerCase();
    return !query || `${note.title} ${(note.tags ?? []).join(' ')} ${note.markdown}`.toLocaleLowerCase().includes(query);
  }).sort((left, right) => {
    if (Boolean(left.pinned) !== Boolean(right.pinned)) return Number(Boolean(right.pinned)) - Number(Boolean(left.pinned));
    if (sortBy === 'title') return left.title.localeCompare(right.title, undefined, { sensitivity: 'base' });
    if (sortBy === 'attached') return (left.localDate ?? '9999-12-31').localeCompare(right.localDate ?? '9999-12-31') || left.title.localeCompare(right.title);
    return (sortBy === 'created' ? right.createdAt : right.updatedAt).localeCompare(sortBy === 'created' ? left.createdAt : left.updatedAt);
  }), [notes, selectedNotebookId, searchQuery, pinnedOnly, selectedTags, sortBy, listOptions]);

  useEffect(() => {
    if (!selectedNote) {
      setTitle(''); setMarkdown(''); setTags([]); setPinned(false); setIsTemplate(false); setLocalDate(''); setDirty(false); setSaving(false);
      return;
    }
    setTitle(selectedNote.title);
    setMarkdown(selectedNote.markdown);
    setTags(selectedNote.tags ?? []);
    setPinned(Boolean(selectedNote.pinned));
    setIsTemplate(Boolean(selectedNote.isTemplate));
    setLocalDate(selectedNote.localDate ?? '');
    setDirty(false);
    setSaving(false);
  }, [selectedNoteId, selectedNote]);

  useEffect(() => {
    if (!selectedNote || !dirty) return;
    let cancelled = false;
    setSaving(true);
    const timer = window.setTimeout(() => {
      saveTimerRef.current = null;
      const save = notesRepository.update(selectedNote.id, {
        title: title.trim() || 'Untitled',
        markdown,
        tags: normalizeTags(tags),
        pinned,
        isTemplate,
        localDate: localDate || undefined,
      }).then((updated) => {
        if (cancelled) return;
        setNotes((current) => current.map((note) => note.id === updated.id ? updated : note));
        window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
        setDirty(false);
        setSaving(false);
      }).catch((error: unknown) => {
        if (cancelled) return;
        setSaving(false);
        onError(error);
      });
      saveInFlightRef.current = save;
      void save.finally(() => { if (saveInFlightRef.current === save) saveInFlightRef.current = null; });
    }, 450);
    saveTimerRef.current = timer;
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (saveTimerRef.current === timer) saveTimerRef.current = null;
    };
  }, [selectedNote?.id, title, markdown, tags, pinned, isTemplate, localDate, dirty]);

  useEffect(() => {
    if (!fullscreen && !moreOpen && !datePickerOpen && !tagPickerOpen && !movePickerOpen && !templatePickerOpen && !infoOpen && !filterOpen && !formatMenuOpen && !noteSearchOpen) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setFullscreen(false); setMoreOpen(false); setDatePickerOpen(false); setTagPickerOpen(false);
      setMovePickerOpen(false); setTemplatePickerOpen(false); setInfoOpen(false); setDeleteConfirmOpen(false);
      setFilterOpen(false); setFormatMenuOpen(null); setNoteSearchOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [fullscreen, moreOpen, datePickerOpen, tagPickerOpen, movePickerOpen, templatePickerOpen, infoOpen, deleteConfirmOpen, filterOpen, formatMenuOpen, noteSearchOpen]);

  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === 'k' && selectedNote) {
        event.preventDefault();
        setNoteSearchOpen(true);
        window.setTimeout(() => noteSearchRef.current?.focus(), 0);
      } else if (command && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        void createNoteRef.current();
      } else if (!command && !event.altKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        void createNoteRef.current();
      } else if (!command && event.key.toLowerCase() === 'p' && selectedNote) {
        event.preventDefault();
        updateDraft(() => setPinned((value) => !value));
      } else if (!command && event.key.toLowerCase() === 'l' && selectedNote) {
        event.preventDefault();
        void copyLink();
      } else if (!command && event.key === 'Delete' && selectedNote) {
        event.preventDefault();
        setDeleteConfirmOpen(true);
      } else if (!command && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && visibleNotes.length) {
        event.preventDefault();
        const index = visibleNotes.findIndex((note) => note.id === selectedNoteId);
        const nextIndex = event.key === 'ArrowDown'
          ? Math.min(visibleNotes.length - 1, index < 0 ? 0 : index + 1)
          : Math.max(0, index < 0 ? visibleNotes.length - 1 : index - 1);
        void selectNote(visibleNotes[nextIndex]!.id);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [selectedNoteId, selectedNote, visibleNotes, pinned]);

  useEffect(() => {
    if (noteSearchOpen) window.setTimeout(() => noteSearchRef.current?.focus(), 0);
  }, [noteSearchOpen]);

  async function persistCurrentNote(): Promise<boolean> {
    if (!selectedNote) return true;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (saveInFlightRef.current) await saveInFlightRef.current;
    if (!dirty) return true;
    try {
      setSaving(true);
      const updated = await notesRepository.update(selectedNote.id, {
        title: title.trim() || 'Untitled', markdown, tags: normalizeTags(tags), pinned, isTemplate,
        localDate: localDate || undefined,
      });
      setNotes((current) => current.map((note) => note.id === updated.id ? updated : note));
      setDirty(false); setSaving(false);
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      return true;
    } catch (error) { setSaving(false); onError(error); return false; }
  }

  async function setNotesView(nextPinnedOnly: boolean) {
    if (!await persistCurrentNote()) return;
    setSelectedNotebookId('');
    setSelectedNoteId((nextPinnedOnly ? notes.find((note) => note.pinned) : notes[0])?.id ?? '');
    window.dispatchEvent(new CustomEvent('softly-forward:notes-filter', { detail: nextPinnedOnly }));
  }

  async function createNotebook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = notebookDraft.trim();
    if (!name) return;
    if (!await persistCurrentNote()) return;
    try {
      const notebook = await notebooksRepository.create({ name });
      setNotebooks((current) => [...current, notebook].sort((left, right) => left.name.localeCompare(right.name)));
      setNotebookDraft(''); setNewNotebookOpen(false); setSelectedNotebookId(notebook.id); setSelectedNoteId('');
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      onNotice('Notebook created.');
    } catch (error) { onError(error); }
  }

  async function createNote() {
    if (!await persistCurrentNote()) return;
    const notebookId = selectedNotebookId || notebooks[0]?.id;
    if (!notebookId) {
      setNewNotebookOpen(true);
      onError(new Error('Create a notebook before adding your first note.'));
      return;
    }
    try {
      const note = await notesRepository.create({ notebookId, title: 'Untitled', markdown: '', tags: [], pinned: false });
      setNotes((current) => [note, ...current]);
      setSelectedNotebookId(notebookId); setSelectedNoteId(note.id); setEditorMode('edit');
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      onNotice('Note created.');
      window.setTimeout(() => document.getElementById('note-title')?.focus(), 0);
    } catch (error) { onError(error); }
  }
  createNoteRef.current = () => { void createNote(); };

  async function selectNotebook(notebookId: string) {
    if (!await persistCurrentNote()) return;
    setSelectedNotebookId(notebookId);
    setSelectedTags([]);
    const nextNote = notes.find((note) => !notebookId || note.notebookId === notebookId);
    setSelectedNoteId(nextNote?.id ?? '');
  }

  async function selectNote(noteId: string) {
    if (noteId === selectedNoteId || !await persistCurrentNote()) return;
    setSelectedNoteId(noteId); setEditorMode('edit'); setEditorFocused(false); setFormatMenuOpen(null); setInsertPopover(null); editorSelectionRef.current = null;
  }

  function updateDraft(update: () => void) {
    update();
    setDirty(true);
  }

  function formatEditor(command: 'bold' | 'italic' | 'strikeThrough' | 'highlight' | 'formatBlock' | 'insertUnorderedList' | 'insertOrderedList' | 'quote' | 'table' | 'code' | 'divider' | 'checklist' | 'undo' | 'redo', blockTag = 'H2') {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const savedRange = restoreEditorSelection(editor);
    if (command === 'highlight') {
      const selection = window.getSelection();
      const range = savedRange ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
      const closestMark = (node: Node | null) => node instanceof Element ? node.closest('mark') : node?.parentElement?.closest('mark') ?? null;
      const startMark = closestMark(range?.startContainer ?? null);
      const endMark = closestMark(range?.endContainer ?? null);
      const currentMark = startMark && startMark === endMark ? startMark : null;
      if (range && !range.collapsed && currentMark && currentMark.contains(range.startContainer) && currentMark.contains(range.endContainer)) {
        const parent = currentMark.parentNode;
        if (parent) {
          while (currentMark.firstChild) parent.insertBefore(currentMark.firstChild, currentMark);
          currentMark.remove();
        }
      } else if (range && !range.collapsed) {
        const fragment = range.extractContents();
        fragment.querySelectorAll('mark').forEach((mark) => {
          const parent = mark.parentNode;
          if (!parent) return;
          while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
          mark.remove();
        });
        const highlighted = document.createElement('mark');
        highlighted.append(fragment);
        range.insertNode(highlighted);
        selection?.removeAllRanges();
        const nextRange = document.createRange();
        nextRange.selectNodeContents(highlighted);
        selection?.addRange(nextRange);
        editorSelectionRef.current = nextRange.cloneRange();
      } else {
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#72aa91';
        document.execCommand('styleWithCSS', false, 'true');
        document.execCommand('hiliteColor', false, accent);
      }
    } else if (command === 'table') {
      document.execCommand('insertHTML', false, '<table><thead><tr><th>Column 1</th><th>Column 2</th></tr></thead><tbody><tr><td>Value</td><td>Value</td></tr></tbody></table><p><br></p>');
    } else if (command === 'checklist') {
      document.execCommand('insertHTML', false, '<ul><li><input type="checkbox" disabled> Task</li></ul><p><br></p>');
    } else if (command === 'quote') {
      document.execCommand('formatBlock', false, 'BLOCKQUOTE');
    } else if (command === 'code') {
      document.execCommand('formatBlock', false, 'PRE');
    } else if (command === 'divider') {
      document.execCommand('insertHorizontalRule', false);
    } else if (command === 'italic') {
      toggleEditorItalic(editor);
    } else if (command === 'formatBlock') {
      document.execCommand('formatBlock', false, blockTag);
    } else {
      document.execCommand(command, false);
    }
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    captureEditorSelection();
    setEditorFocused(true);
  }

  function openInsertPopover(kind: 'link' | 'image') {
    captureEditorSelection();
    setInsertError('');
    setFormatMenuOpen(null);
    if (insertPopover === kind) {
      setInsertPopover(null);
      setEditorFocused(false);
      return;
    }
    setInsertPopover(kind);
    if (kind === 'link') setLinkDraft('https://');
    else { setImageDraft('https://'); setImageAltDraft(''); }
  }

  function insertLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const editor = editorRef.current;
    const href = linkDraft.trim();
    if (!editor) return;
    if (!/^(https?:\/\/|mailto:|(?:softly-forward|flow):\/\/notes\/)/i.test(href)) {
      setInsertError('Enter a link that starts with https://, http://, or mailto:.');
      return;
    }
    editor.focus();
    const range = restoreEditorSelection(editor);
    if (!range) {
      setInsertError('Click in the note where you want to add the link, then try again.');
      return;
    }
    const link = document.createElement('a');
    link.href = href;
    if (range.collapsed) link.textContent = href;
    else link.append(range.extractContents());
    range.insertNode(link);
    const nextRange = document.createRange();
    nextRange.setStartAfter(link);
    nextRange.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(nextRange);
    editorSelectionRef.current = nextRange.cloneRange();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    setInsertPopover(null);
    setEditorFocused(true);
  }

  function insertImage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const editor = editorRef.current;
    const src = imageDraft.trim();
    if (!editor) return;
    if (!/^(https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(src)) {
      setInsertError('Enter a public https image URL or a supported image data URL.');
      return;
    }
    editor.focus();
    const range = restoreEditorSelection(editor);
    if (!range) {
      setInsertError('Click in the note where you want to add the image, then try again.');
      return;
    }
    const image = document.createElement('img');
    image.src = src;
    image.alt = imageAltDraft.trim();
    range.deleteContents();
    range.insertNode(image);
    const nextRange = document.createRange();
    nextRange.setStartAfter(image);
    nextRange.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(nextRange);
    editorSelectionRef.current = nextRange.cloneRange();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    setInsertPopover(null);
    setEditorFocused(true);
  }

  function handleEditorShortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    const command = key === 'b' && !event.shiftKey ? 'bold'
      : key === 'i' && !event.shiftKey ? 'italic'
        : key === 's' && event.shiftKey ? 'strikeThrough'
          : key === 'h' && event.shiftKey ? 'highlight' : null;
    if (command) {
      event.preventDefault();
      formatEditor(command);
    }
  }

  async function moveNote(notebookId: string) {
    if (!selectedNote || notebookId === selectedNote.notebookId) { setMovePickerOpen(false); return; }
    if (!await persistCurrentNote()) return;
    try {
      const updated = await notesRepository.update(selectedNote.id, { notebookId });
      setNotes((current) => current.map((note) => note.id === updated.id ? updated : note));
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      setSelectedNotebookId(notebookId); setMovePickerOpen(false); setMoreOpen(false);
      onNotice('Note moved.');
    } catch (error) { onError(error); }
  }

  async function deleteNote() {
    if (!selectedNote) return;
    try {
      const deletingId = selectedNote.id;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (saveInFlightRef.current) await saveInFlightRef.current;
      if (!await notesRepository.delete(deletingId)) throw new Error('This note could not be found on this device.');
      const next = visibleNotes.find((note) => note.id !== deletingId);
      setNotes((current) => current.filter((note) => note.id !== deletingId));
      setSelectedNoteId(next?.id ?? ''); setDirty(false); setSaving(false); setMoreOpen(false); setInfoOpen(false); setDeleteConfirmOpen(false);
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      onNotice('Note deleted.');
    } catch (error) { onError(error); }
  }

  function addTag(value = tagDraft) {
    const normalized = normalizeTags([...tags, ...value.split(',')]);
    if (normalized.length !== tags.length) updateDraft(() => setTags(normalized));
    setTagDraft('');
  }

  function toggleTagFilter(tag: string) {
    setSelectedTags((current) => current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]);
  }

  function searchWithinNote(backwards = false) {
    const query = noteSearchQuery.trim();
    if (!query) return;
    const find = (window as Window & { find?: (text: string, caseSensitive?: boolean, backwards?: boolean, wrapAround?: boolean, wholeWord?: boolean, searchInFrames?: boolean, showDialog?: boolean) => boolean }).find;
    find?.(query, false, backwards, true, false, true, false);
  }

  function handleTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTag(); }
    else if (event.key === 'Backspace' && !tagDraft && tags.length) { updateDraft(() => setTags(tags.slice(0, -1))); }
  }

  async function copyLink() {
    if (!selectedNote) return;
    try {
      await copyToClipboard(`softly-forward://notes/${selectedNote.id}`);
      setMoreOpen(false);
      onNotice('Softly Forward note link copied.');
    } catch (error) { onError(error); }
  }

  async function shareNote() {
    if (!selectedNote) return;
    if (!await persistCurrentNote()) return;
    const payload = `${title.trim() || selectedNote.title}\n\n${markdown}`.trim();
    try {
      if (navigator.share) await navigator.share({ title: title.trim() || selectedNote.title, text: payload });
      else { await copyToClipboard(payload); onNotice('Markdown copied. Paste it into the app you want to share with.'); }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      try { await copyToClipboard(payload); onNotice('Markdown copied. Paste it into the app you want to share with.'); }
      catch (copyError) { onError(copyError); }
    }
  }

  async function applyTemplate(templateId: string) {
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    if (!await persistCurrentNote()) return;
    updateDraft(() => setMarkdown(template.markdown));
    setTemplatePickerOpen(false); setMoreOpen(false); setEditorMode('edit');
    window.setTimeout(() => editorRef.current?.focus(), 0);
  }

  async function toggleTemplate() {
    if (!selectedNote) return;
    const next = !isTemplate;
    updateDraft(() => setIsTemplate(next));
    setMoreOpen(false);
    onNotice(next ? 'This note is now available as a template.' : 'Template status removed.');
  }

  async function renameNotebook(notebook: Notebook) {
    const name = window.prompt('Notebook name', notebook.name)?.trim();
    if (!name || name === notebook.name) return;
    try {
      const updated = await notebooksRepository.update(notebook.id, { name });
      setNotebooks((current) => current.map((item) => item.id === updated.id ? updated : item));
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      onNotice('Notebook renamed.');
    } catch (error) { onError(error); }
  }

  async function deleteNotebook(notebook: Notebook) {
    if (!window.confirm(`Delete notebook “${notebook.name}”? It must be empty.`)) return;
    try {
      await notebooksRepository.delete(notebook.id);
      setNotebooks((current) => current.filter((item) => item.id !== notebook.id));
      if (selectedNotebookId === notebook.id) setSelectedNotebookId('');
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      onNotice('Notebook deleted.');
    } catch (error) { onError(error); }
  }

  return <>
    {actionHost ? createPortal(<div className="notes-page-actions" aria-label="Note actions">
      <button className={`note-tool-button${!pinnedOnly && !selectedNotebookId ? ' active' : ''}`} type="button" title="View all notes" aria-label="View all notes" aria-pressed={!pinnedOnly && !selectedNotebookId} onClick={() => void setNotesView(false)}><AppIcon name="notes" size={18} /></button>
      <button className={`note-tool-button${pinnedOnly ? ' active' : ''}`} type="button" title="Pinned notes" aria-label="Pinned notes" aria-pressed={pinnedOnly} onClick={() => void setNotesView(true)}><AppIcon name="pin" size={18} /></button>
      {selectedNote && <>
      <button className={`note-tool-button${pinned ? ' active' : ''}`} type="button" title={pinned ? 'Unpin note' : 'Pin note'} aria-label={pinned ? 'Unpin note' : 'Pin note'} aria-pressed={pinned} onClick={() => updateDraft(() => setPinned((value) => !value))}><AppIcon name="pin" size={19} /></button>
      <div className="note-topbar-anchor"><button className={`note-tool-button${localDate ? ' active' : ''}`} type="button" title="Attach date" aria-label="Attach date" aria-expanded={datePickerOpen} onClick={() => { setDatePickerOpen((open) => !open); setTagPickerOpen(false); setMovePickerOpen(false); setMoreOpen(false); }}><AppIcon name="calendar" size={19} /></button>
        {datePickerOpen && <div className="note-toolbar-popover"><label htmlFor="note-date">Attached date</label><input id="note-date" type="date" value={localDate} onChange={(event) => updateDraft(() => setLocalDate(event.target.value))} /><button type="button" className="text-button" onClick={() => { updateDraft(() => setLocalDate('')); setDatePickerOpen(false); }}>Remove date</button></div>}
      </div>
      <div className="note-topbar-anchor"><button className={`note-tool-button${tagPickerOpen ? ' active' : ''}`} type="button" title="Edit tags" aria-label="Edit tags" aria-expanded={tagPickerOpen} onClick={() => { setTagPickerOpen((open) => !open); setDatePickerOpen(false); setMovePickerOpen(false); setMoreOpen(false); }}><AppIcon name="tag" size={19} /></button>
        {tagPickerOpen && <div className="note-toolbar-popover note-tag-popover"><label htmlFor="note-tags">Tags</label><div className="note-tag-chips">{tags.map((tag) => <button type="button" key={tag} className="note-tag-chip" onClick={() => updateDraft(() => setTags((current) => current.filter((item) => item !== tag)))}>{tag} <span aria-hidden="true">×</span></button>)}</div><input id="note-tags" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={handleTagKeyDown} onBlur={() => { if (tagDraft.trim()) addTag(); }} placeholder="Add a tag…" /><small>Press Enter to add a tag</small></div>}
      </div>
      <div className="note-topbar-anchor"><button className="note-tool-button" type="button" title="Move note to notebook" aria-label="Move note to notebook" aria-expanded={movePickerOpen} onClick={() => { setMovePickerOpen((open) => !open); setDatePickerOpen(false); setTagPickerOpen(false); setMoreOpen(false); }}><AppIcon name="book" size={19} /></button>
        {movePickerOpen && <div className="note-toolbar-popover"><label htmlFor="move-note-notebook">Notebook</label><select id="move-note-notebook" aria-label="Move note to notebook" value={selectedNote.notebookId} onChange={(event) => void moveNote(event.target.value)}>{notebooks.map((notebook) => <option key={notebook.id} value={notebook.id}>{notebook.name}</option>)}</select></div>}
      </div>
      <button className="note-tool-button" type="button" title="Share note" aria-label="Share note" onClick={() => void shareNote()}><AppIcon name="share" size={19} /></button>
      <div className="note-topbar-anchor"><button className={`note-tool-button note-more-trigger${moreOpen ? ' active' : ''}`} type="button" title="More actions" aria-label="More actions" aria-expanded={moreOpen} onClick={() => { setMoreOpen((open) => !open); setDatePickerOpen(false); setTagPickerOpen(false); setMovePickerOpen(false); }}><AppIcon name="more" size={20} /></button>
        {moreOpen && <div className="note-more-menu" role="menu" aria-label="More note actions">
          <div className="note-menu-group"><span>Font size</span><div className="note-font-picker" role="group" aria-label="Note font size">{(['small', 'normal', 'large'] as const).map((size) => <button type="button" key={size} className={`font-size-${size}${fontSize === size ? ' active' : ''}`} aria-label={`${size} font`} aria-pressed={fontSize === size} onClick={() => setFontSize(size)}>{size === 'small' ? 'A' : size === 'normal' ? 'A' : 'A'}</button>)}</div></div>
          <div className="note-menu-group"><span>Note view</span><button type="button" role="menuitem" onClick={() => { setEditorMode((mode) => mode === 'edit' ? 'preview' : 'edit'); setMoreOpen(false); }}>{editorMode === 'edit' ? 'Preview note' : 'Edit note'}</button></div>
          <div className="note-menu-group"><span>Templates</span><button type="button" role="menuitem" onClick={() => { setTemplatePickerOpen((open) => !open); setMovePickerOpen(false); }}>{templates.length ? 'Apply template…' : 'No templates yet'}</button><button type="button" role="menuitem" onClick={() => void toggleTemplate()}>{isTemplate ? 'Remove as template' : 'Use as template'}</button>{templatePickerOpen && templates.length > 0 && <select aria-label="Apply a template" value="" onChange={(event) => void applyTemplate(event.target.value)}><option value="" disabled>Choose a template…</option>{templates.filter((template) => template.id !== selectedNote.id).map((template) => <option key={template.id} value={template.id}>{template.title}</option>)}</select>}</div>
          <div className="note-menu-group"><span>Actions</span><button type="button" role="menuitem" onClick={() => { setInfoOpen(true); setMoreOpen(false); }}>Get info</button><button type="button" role="menuitem" onClick={() => void copyLink()}>Copy link</button><button type="button" role="menuitem" onClick={() => { void copyToClipboard(selectedNote.id).then(() => { setMoreOpen(false); onNotice('Note ID copied.'); }).catch(onError); }}>Copy ID</button><button className="danger-text" type="button" role="menuitem" onClick={() => { setDeleteConfirmOpen(true); setMoreOpen(false); }}>Delete note</button></div>
        </div>}
      </div>
      </>}
    </div>, actionHost) : null}
    <section className={`notes-workspace${fullscreen ? ' is-fullscreen' : ''}${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`} aria-label="Notes" style={{ '--notes-sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
    <aside className={`notes-list-pane${sidebarCollapsed ? ' is-collapsed' : ''}`} aria-label="Note list">
      <SidebarResizeHandle value={sidebarWidth} min={210} max={400} label="notes sidebar" cssVariable="--notes-sidebar-width" variableTarget=".notes-workspace" onChange={onSidebarWidthChange} />
      <div className="notes-pane-heading notes-library-heading">
        <div className="notes-sidebar-heading-copy">
          <p className="sidebar-caption">WORKSPACE</p>
        </div>
        <div className="notes-sidebar-heading-actions">
          <button type="button" className={`notes-view-shortcut${!selectedNotebookId && !pinnedOnly ? ' active' : ''}`} title="View all notes" aria-label="View all notes" aria-pressed={!selectedNotebookId && !pinnedOnly} onClick={() => { setSelectedNotebookId(''); setSelectedNoteId(notes[0]?.id ?? ''); window.dispatchEvent(new CustomEvent('softly-forward:notes-filter', { detail: false })); }}><AppIcon name="notes" size={17} /></button>
          <button type="button" className={`notes-view-shortcut${pinnedOnly ? ' active' : ''}`} title="Pinned notes" aria-label="Pinned notes" aria-pressed={pinnedOnly} onClick={() => { setSelectedNotebookId(''); setSelectedNoteId(notes.find((note) => note.pinned)?.id ?? ''); window.dispatchEvent(new CustomEvent('softly-forward:notes-filter', { detail: true })); }}><AppIcon name="pin" size={17} /></button>
          <div className="notes-filter-anchor">
          <button type="button" className={`notes-filter-trigger${selectedTags.length ? ' has-filter' : ''}`} title="Filter and sort notes" aria-label="Filter and sort notes" aria-expanded={filterOpen} aria-pressed={selectedTags.length > 0} onClick={() => setFilterOpen((open) => !open)}><AppIcon name="eye" size={19} /></button>
          {filterOpen && <div className="notes-filter-popover" role="dialog" aria-label="Filter and sort notes">
            <div className="notes-filter-column"><h3>Filter by tag</h3>{availableTags.length ? <div className="notes-filter-tags">{availableTags.map((tag) => <label key={tag}><input type="checkbox" checked={selectedTags.includes(tag)} onChange={() => toggleTagFilter(tag)} /><span>{tag}</span></label>)}</div> : <p className="notes-filter-empty">No tags yet</p>}
              <h3>Other filters</h3><label className="notes-filter-check"><input type="checkbox" checked={listOptions.templatesOnly} onChange={(event) => setListOptions((current) => ({ ...current, templatesOnly: event.target.checked }))} />Only templates</label>
              <h3>Filter tags using</h3><div className="notes-filter-segment" role="group" aria-label="Filter tags using">{(['and', 'or'] as const).map((mode) => <button key={mode} type="button" className={listOptions.tagsUsing === mode ? 'selected' : ''} aria-pressed={listOptions.tagsUsing === mode} onClick={() => setListOptions((current) => ({ ...current, tagsUsing: mode }))}>{mode}</button>)}</div>
            </div>
            <div className="notes-filter-column"><h3>Sort by</h3><div className="notes-sort-options" role="group" aria-label="Sort notes">{([{ id: 'title', label: 'By name ↑' }, { id: 'created', label: 'By age' }, { id: 'updated', label: 'By last updated' }, { id: 'attached', label: 'By attached date' }] as const).map((option) => <button key={option.id} type="button" className={sortBy === option.id ? 'selected' : ''} aria-pressed={sortBy === option.id} onClick={() => setSortBy(option.id)}>{option.label}</button>)}</div>
              <h3>Display options</h3><label className="notes-filter-check"><input type="checkbox" checked={listOptions.showPreview} onChange={(event) => setListOptions((current) => ({ ...current, showPreview: event.target.checked }))} />Show preview</label><label className="notes-filter-check"><input type="checkbox" checked={listOptions.showTimestamp} onChange={(event) => setListOptions((current) => ({ ...current, showTimestamp: event.target.checked }))} />Show timestamp</label><label className="notes-filter-check"><input type="checkbox" checked={listOptions.showTags} onChange={(event) => setListOptions((current) => ({ ...current, showTags: event.target.checked }))} />Show tags</label>
              <h3>Timestamp shown</h3><div className="notes-timestamp-options" role="group" aria-label="Timestamp shown"><button type="button" className={listOptions.timestamp === 'created' ? 'selected' : ''} aria-pressed={listOptions.timestamp === 'created'} onClick={() => setListOptions((current) => ({ ...current, timestamp: 'created' }))}>create</button><button type="button" className={listOptions.timestamp === 'updated' ? 'selected' : ''} aria-pressed={listOptions.timestamp === 'updated'} onClick={() => setListOptions((current) => ({ ...current, timestamp: 'updated' }))}>last change</button></div>
              <button className="notes-clear-filter" type="button" onClick={() => { setSelectedTags([]); setListOptions((current) => ({ ...current, templatesOnly: false })); window.dispatchEvent(new CustomEvent('softly-forward:notes-filter', { detail: false })); }}>CLEAR FILTER</button>
            </div>
          </div>}
          </div>
          <button className="sidebar-collapse-toggle notes-sidebar-collapse-toggle" type="button" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={sidebarCollapsed} onClick={onToggleSidebar}>
            <span aria-hidden="true">{sidebarCollapsed ? '›' : '‹'}</span>
          </button>
        </div>
      </div>
      <div className="notes-sidebar-scroll-area">
      <div className="notes-sidebar-navigation">
        <section className="notes-notebook-section" aria-labelledby="notes-notebook-heading">
          <p id="notes-notebook-heading" className="notes-sidebar-section-label">NOTEBOOKS</p>
          <div className="notes-notebook-list">
            {notebooks.map((notebook) => <div className="notes-notebook-menu-row" key={notebook.id}>
              <button className={`notes-navigation-button notes-notebook-navigation-button${selectedNotebookId === notebook.id ? ' active' : ''}`} type="button" aria-current={selectedNotebookId === notebook.id ? 'page' : undefined} onClick={() => void selectNotebook(notebook.id)}><AppIcon name="book" size={17} /><span>{notebook.name}</span><small>{notes.filter((note) => note.notebookId === notebook.id).length}</small></button>
              <details className="notes-notebook-options"><summary aria-label={`${notebook.name} options`}>⋯</summary><button type="button" onClick={() => void renameNotebook(notebook)}>Rename notebook</button><button type="button" className="danger-text" onClick={() => void deleteNotebook(notebook)}>Delete notebook</button></details>
            </div>)}
          </div>
          <button className="notes-new-notebook-action" type="button" onClick={() => { setNewNotebookOpen(true); window.setTimeout(() => document.getElementById('new-notebook-name')?.focus(), 0); }}><AppIcon name="plus" size={15} /><span>New notebook</span></button>
        </section>
      </div>
      {newNotebookOpen && <form className="notebook-create" onSubmit={(event) => void createNotebook(event)}>
        <label className="sr-only" htmlFor="new-notebook-name">New notebook name</label>
        <input id="new-notebook-name" value={notebookDraft} onChange={(event) => setNotebookDraft(event.target.value)} placeholder="Notebook name…" maxLength={120} required autoFocus />
        <button className="button small primary" type="submit">Add</button>
      </form>}
      <p className="notes-sidebar-section-label notes-list-section-label">NOTES</p>
      {loading ? <p className="notes-sidebar-empty">Loading notes…</p> : visibleNotes.length ? <div className="note-list">{visibleNotes.map((note) => <button key={note.id} type="button" className={`note-list-item${selectedNoteId === note.id ? ' active' : ''}`} onClick={() => void selectNote(note.id)}>
        <span className="note-list-item-title">{note.pinned ? <span className="note-list-pin" aria-label="Pinned"><AppIcon name="pin" size={13} /></span> : null}{note.title}</span>
        {listOptions.showPreview && <span className="note-list-item-preview">{note.markdown.trim().slice(0, 120) || 'No text yet'}</span>}
        {listOptions.showTimestamp && <span className="note-list-item-date">{note.isTemplate ? 'Template · ' : ''}{!selectedNotebookId ? `${notebooks.find((item) => item.id === note.notebookId)?.name ?? 'Notebook'} · ` : ''}{displayDate(listOptions.timestamp === 'created' ? note.createdAt.slice(0, 10) : note.updatedAt.slice(0, 10))}</span>}
        {listOptions.showTags && note.tags?.length ? <span className="note-list-item-tags">{note.tags.map((tag) => <span key={tag}>{tag}</span>)}</span> : null}
      </button>)}</div> : <div className="notes-sidebar-empty">{notebooks.length === 0 ? 'Create a notebook to start collecting notes.' : searchQuery ? 'No notes match this search.' : pinnedOnly ? 'No pinned notes yet. Pin one to keep it here.' : 'No notes here yet.'}</div>}
      </div>
      <div className="notes-notebook-footer">
        <button type="button" className="notes-create-button" title="Create a note" aria-label="Create a note" onClick={() => void createNote()}><AppIcon name="plus" size={21} /></button>
      </div>
    </aside>

    <main className="note-editor-pane">
      {selectedNote ? <article className={`note-editor note-font-${fontSize}`} onBlur={(event) => {
        const nextTarget = event.relatedTarget;
        if (!event.currentTarget.contains(nextTarget as Node | null)) {
          setEditorFocused(false); setFormatMenuOpen(null); setInsertPopover(null);
          void persistCurrentNote();
        }
      }}>
        <div className="note-editor-content">
          <label className="sr-only" htmlFor="note-title">Note title</label>
          <input id="note-title" className="note-title-input" value={title} onChange={(event) => updateDraft(() => setTitle(event.target.value))} onBlur={() => { if (!title.trim()) setTitle(selectedNote.title || 'Untitled'); }} maxLength={240} placeholder="Untitled" />
          {(localDate || isTemplate) && <div className="note-editor-context">{localDate && <span className="note-date-chip">{displayDate(localDate)}</span>}{isTemplate && <span className="note-template-chip">Template</span>}</div>}
          {editorMode === 'edit' ? <RichMarkdownEditor key={selectedNote.id} editorRef={editorRef} value={markdown} onChange={(value) => updateDraft(() => setMarkdown(value))} onKeyDown={handleEditorShortcut} onFocus={() => setEditorFocused(true)} onBlur={() => { if (!formatMenuOpen && !insertPopover) setEditorFocused(false); }} /> : <div className="note-markdown-rendered"><MarkdownPreview value={markdown} empty="Write something down…" /></div>}
          <footer className="note-editor-footer"><span role="status">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span><span>{markdown.trim() ? `${markdown.trim().split(/\s+/).length} words` : ''}</span></footer>
        </div>
        {editorMode === 'edit' && <>
          {noteSearchOpen && <div className="note-inline-search"><label className="sr-only" htmlFor="note-inline-search">Search in note</label><input id="note-inline-search" ref={noteSearchRef} value={noteSearchQuery} onChange={(event) => setNoteSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); searchWithinNote(event.shiftKey); } else if (event.key === 'Escape') setNoteSearchOpen(false); }} placeholder="Search inline or press Ctrl+K" /><button type="button" aria-label="Previous match" onClick={() => searchWithinNote(true)}><AppIcon name="chevron-left" size={16} /></button><button type="button" aria-label="Next match" onClick={() => searchWithinNote()}><AppIcon name="chevron-right" size={16} /></button><button type="button" aria-label="Close note search" onClick={() => { setNoteSearchOpen(false); setNoteSearchQuery(''); }}><AppIcon name="close" size={16} /></button></div>}
          {(editorFocused || formatMenuOpen !== null || insertPopover !== null) && <div className="note-format-tools" role="toolbar" aria-label="Note formatting" onMouseDown={captureEditorSelection}>
            <div className="note-format-anchor"><button type="button" title="Basic formatting" aria-label="Basic formatting" aria-expanded={formatMenuOpen === 'basic'} onMouseDown={(event) => { captureEditorSelection(); event.preventDefault(); }} onClick={() => setFormatMenuOpen((open) => open === 'basic' ? null : 'basic')}><strong>B</strong></button>{formatMenuOpen === 'basic' && <div className="note-format-popover" role="menu" aria-label="Basic formatting" onMouseDown={(event) => event.preventDefault()}><button type="button" role="menuitem" onClick={() => { formatEditor('bold'); setFormatMenuOpen(null); }}>Bold <kbd>Ctrl+B</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('italic'); setFormatMenuOpen(null); }}>Italic <kbd>Ctrl+I</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('strikeThrough'); setFormatMenuOpen(null); }}>Strikethrough <kbd>Ctrl+Shift+S</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('highlight'); setFormatMenuOpen(null); }}>Highlight <kbd>Ctrl+Shift+H</kbd></button></div>}</div>
            <div className="note-format-anchor"><button type="button" title="Heading" aria-label="Heading" aria-expanded={formatMenuOpen === 'heading'} onMouseDown={(event) => event.preventDefault()} onClick={() => setFormatMenuOpen((open) => open === 'heading' ? null : 'heading')}>H</button>{formatMenuOpen === 'heading' && <div className="note-format-popover note-heading-popover" role="menu" aria-label="Heading level" onMouseDown={(event) => event.preventDefault()}>{[1, 2, 3, 4, 5].map((level) => <button key={level} type="button" role="menuitem" onClick={() => { formatEditor('formatBlock', `H${level}`); setFormatMenuOpen(null); }}>Heading {level}<kbd>Ctrl+Alt+{level}</kbd></button>)}</div>}</div>
            <div className="note-format-anchor"><button type="button" title="Lists" aria-label="Lists" aria-expanded={formatMenuOpen === 'list'} onMouseDown={(event) => event.preventDefault()} onClick={() => setFormatMenuOpen((open) => open === 'list' ? null : 'list')}><AppIcon name="list" size={18} /></button>{formatMenuOpen === 'list' && <div className="note-format-popover" role="menu" aria-label="List formatting" onMouseDown={(event) => event.preventDefault()}><button type="button" role="menuitem" onClick={() => { formatEditor('insertUnorderedList'); setFormatMenuOpen(null); }}>Bullet list <kbd>Ctrl+Shift+8</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('insertOrderedList'); setFormatMenuOpen(null); }}>Numbered list <kbd>Ctrl+Shift+7</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('checklist'); setFormatMenuOpen(null); }}>Checklist <kbd>Ctrl+Shift+9</kbd></button></div>}</div>
            <div className="note-format-anchor"><button type="button" title="Link" aria-label="Link" aria-expanded={insertPopover === 'link'} onMouseDown={(event) => { captureEditorSelection(); event.preventDefault(); }} onClick={() => openInsertPopover('link')}><AppIcon name="link" size={17} /></button>{insertPopover === 'link' && <form className="note-format-popover note-insert-popover" onSubmit={insertLink} onKeyDown={(event) => { if (event.key === 'Escape') { setInsertPopover(null); setEditorFocused(false); } }}><label htmlFor="note-link-url">Type or paste a link</label><div className="note-insert-row"><input id="note-link-url" autoFocus value={linkDraft} onChange={(event) => { setLinkDraft(event.target.value); setInsertError(''); }} placeholder="https://example.com" /><button type="submit" aria-label="Insert link"><AppIcon name="check" size={17} /></button></div>{insertError && <p role="alert">{insertError}</p>}</form>}</div>
            <div className="note-format-anchor"><button type="button" title="Image" aria-label="Image" aria-expanded={insertPopover === 'image'} onMouseDown={(event) => { captureEditorSelection(); event.preventDefault(); }} onClick={() => openInsertPopover('image')}><AppIcon name="image" size={17} /></button>{insertPopover === 'image' && <form className="note-format-popover note-insert-popover" onSubmit={insertImage} onKeyDown={(event) => { if (event.key === 'Escape') { setInsertPopover(null); setEditorFocused(false); } }}><label htmlFor="note-image-url">Type or paste image URL</label><input id="note-image-url" autoFocus value={imageDraft} onChange={(event) => { setImageDraft(event.target.value); setInsertError(''); }} placeholder="https://example.com/image.png" /><input aria-label="Image description" value={imageAltDraft} onChange={(event) => setImageAltDraft(event.target.value)} placeholder="Image description (optional)" /><div className="note-insert-footer"><span>Public https images are supported.</span><button type="submit" aria-label="Insert image"><AppIcon name="check" size={17} /></button></div>{insertError && <p role="alert">{insertError}</p>}</form>}</div>
            <button type="button" title="Table" aria-label="Table" onMouseDown={(event) => event.preventDefault()} onClick={() => formatEditor('table')}><AppIcon name="table" size={17} /></button>
            <button type="button" title="Quote" aria-label="Quote" onMouseDown={(event) => event.preventDefault()} onClick={() => formatEditor('quote')}><AppIcon name="quote" size={17} /></button>
            <button type="button" title="Code block" aria-label="Code block" onMouseDown={(event) => event.preventDefault()} onClick={() => formatEditor('code')}><AppIcon name="code" size={17} /></button>
            <button type="button" title="Find in note" aria-label="Find in note" aria-pressed={noteSearchOpen} onMouseDown={(event) => event.preventDefault()} onClick={() => setNoteSearchOpen((open) => !open)}><AppIcon name="search" size={17} /></button>
            <div className="note-format-anchor"><button type="button" title="More formatting" aria-label="More formatting" aria-expanded={formatMenuOpen === 'more'} onMouseDown={(event) => event.preventDefault()} onClick={() => setFormatMenuOpen((open) => open === 'more' ? null : 'more')}><AppIcon name="more" size={18} /></button>{formatMenuOpen === 'more' && <div className="note-format-popover" role="menu" aria-label="More formatting" onMouseDown={(event) => event.preventDefault()}><button type="button" role="menuitem" onClick={() => { formatEditor('divider'); setFormatMenuOpen(null); }}>Horizontal line</button><button type="button" role="menuitem" onClick={() => { formatEditor('undo'); setFormatMenuOpen(null); }}>Undo <kbd>Ctrl+Z</kbd></button><button type="button" role="menuitem" onClick={() => { formatEditor('redo'); setFormatMenuOpen(null); }}>Redo <kbd>Ctrl+Shift+Z</kbd></button></div>}</div>
          </div>}
        </>}
      </article> : <div className="notes-empty-main"><span className="notes-empty-icon" aria-hidden="true"><AppIcon name={emptyPinnedView ? 'pin' : 'notes'} size={22} /></span><h2>{emptyPinnedView ? 'Nothing pinned yet' : notebooks.length ? 'Choose a note' : 'Your notes, in one quiet place'}</h2><p>{emptyPinnedView ? 'Pin a note to keep it close at hand.' : notebooks.length ? 'Select a note from the list or create a new one.' : 'Create a notebook, then capture ideas, references, and working notes.'}</p>{emptyPinnedView ? <button className="button primary" type="button" onClick={() => { setSelectedNotebookId(''); setSelectedNoteId(notes[0]?.id ?? ''); window.dispatchEvent(new CustomEvent('softly-forward:notes-filter', { detail: false })); }}>View all notes</button> : notebooks.length > 0 && <button className="button primary" type="button" onClick={() => void createNote()}>New note</button>}</div>}
    </main>
    {infoOpen && selectedNote && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setInfoOpen(false); }}><section className="note-info-dialog" role="dialog" aria-modal="true" aria-labelledby="note-info-heading"><div className="form-heading"><div><p className="eyebrow">Note details</p><h3 id="note-info-heading">{selectedNote.title}</h3></div><button className="routine-close-button" type="button" aria-label="Close note details" onClick={() => setInfoOpen(false)}>×</button></div><dl><dt>Notebook</dt><dd>{notebooks.find((item) => item.id === selectedNote.notebookId)?.name ?? 'Unknown'}</dd><dt>Created</dt><dd>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(selectedNote.createdAt))}</dd><dt>Last updated</dt><dd>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(selectedNote.updatedAt))}</dd><dt>Note ID</dt><dd>{selectedNote.id}</dd>{localDate && <><dt>Attached date</dt><dd>{displayDate(localDate)}</dd></>}</dl></section></div>}
    {deleteConfirmOpen && selectedNote && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeleteConfirmOpen(false); }}><section className="note-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-note-title"><div className="form-heading"><div><p className="eyebrow">Delete note</p><h3 id="delete-note-title">Delete “{selectedNote.title}”?</h3></div><button className="routine-close-button" type="button" aria-label="Cancel delete" onClick={() => setDeleteConfirmOpen(false)}>×</button></div><p>This note will be removed from this device.</p><div className="form-actions"><button className="button" type="button" onClick={() => setDeleteConfirmOpen(false)}>Cancel</button><button className="button danger-button" type="button" onClick={() => void deleteNote()}>Delete note</button></div></section></div>}
  </section></>;
}
