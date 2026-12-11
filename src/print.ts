import { type Note, splitNote } from './db';

export function safeFileName(name: string, fallback = 'Note'): string {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/, '');
  return s || fallback;
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Print just this note: the print stylesheet hides everything except #print-area. */
export function printNote(note: Note) {
  const area = document.getElementById('print-area')!;
  const { title, rest } = splitNote(note.body);
  area.replaceChildren();
  const h = document.createElement('h1');
  h.textContent = title || 'Untitled note';
  const body = document.createElement('div');
  body.className = 'print-body';
  body.textContent = rest;
  area.append(h, body);

  // The document title becomes the suggested file name for "Save as PDF".
  const oldTitle = document.title;
  document.title = safeFileName(title, 'Note');
  const restore = () => {
    document.title = oldTitle;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);
  window.print();
  // Some mobile browsers never fire afterprint.
  setTimeout(restore, 60_000);
}

// The built-in PDF fonts only cover Latin-1, so swap common typographic characters and drop the rest.
function pdfSafe(s: string): string {
  return s
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•●◦]/g, '·')
    .replace(/ /g, ' ')
    .replace(/\t/g, '    ')
    .normalize('NFC')
    .replace(/[^\n -~ -ÿ]/g, '');
}

/**
 * Fallback for phones where Print does not work: make a PDF of the note and hand it to the
 * share sheet (where the user can pick Print, Drive, email...). Without file sharing, download it.
 */
export async function shareNotePdf(note: Note): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const { jsPDF } = await import('jspdf');
  const { title, rest } = splitNote(note.body);
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const margin = 72;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const width = pageW - margin * 2;
  let y = margin;

  const write = (text: string, size: number, bold: boolean, lineH: number) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const lines: string[] = doc.splitTextToSize(pdfSafe(text), width);
    for (const line of lines) {
      if (y + lineH > pageH - margin) {
        doc.addPage();
        y = margin;
      }
      y += lineH;
      doc.text(line, margin, y - lineH * 0.25);
    }
  };

  write(title || 'Untitled note', 16, true, 22);
  y += 10;
  if (rest) write(rest, 12, false, 17);

  const fileName = `${safeFileName(title, 'Note')}.pdf`;
  const file = new File([doc.output('blob')], fileName, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: title || 'Note' });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  downloadBlob(file, fileName);
  return 'downloaded';
}
