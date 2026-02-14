
export interface Book {
  id: string;
  title: string;
  author: string;
  cover: string;
  content: string;
  progress: number;
  source: 'kindle' | 'local' | 'demo';
  lastSynced?: string;
}

export enum Voice {
  Kore = 'Kore',
  Puck = 'Puck',
  Charon = 'Charon',
  Fenrir = 'Fenrir',
  Zephyr = 'Zephyr'
}

export interface PlaybackState {
  isPlaying: boolean;
  currentBook: Book | null;
  selectedVoice: Voice;
  speed: number;
}
