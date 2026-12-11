export interface NoteColor {
  id: string;
  name: string;
  hex: string;
}

export const COLORS: NoteColor[] = [
  { id: 'green', name: 'Green', hex: '#22C55E' },
  { id: 'lime', name: 'Lime', hex: '#84CC16' },
  { id: 'sky', name: 'Sky', hex: '#0EA5E9' },
  { id: 'sun', name: 'Sunshine', hex: '#EAB308' },
  { id: 'coral', name: 'Coral', hex: '#F97362' },
  { id: 'lavender', name: 'Lavender', hex: '#A78BFA' },
];

export const colorById = (id: string | null | undefined) => COLORS.find((c) => c.id === id) ?? null;
