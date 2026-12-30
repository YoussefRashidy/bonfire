export type MusicTrack =
  | {
      id?: string;
      title: string;
      artist: string;
      source: 'youtube';
      videoId: string;
    }
  | {
      id?: string;
      title: string;
      artist: string;
      source: 'audio';
      /** Path relative to public/ (resolved with import.meta.env.BASE_URL) */
      audioPath: string;
    };

export const DEFAULT_TRACK_ID = 'vampires-piano';

export const MUSIC_TRACKS: MusicTrack[] = [
  {
    id: 'firelink-shrine',
    title: 'Firelink Shrine',
    artist: 'Motoi Sakuraba',
    source: 'youtube',
    videoId: 'Gjht7acg9d4',
  },
  {
    id: 'vampires-piano',
    title: "Vampire's Piano",
    artist: 'TAD',
    source: 'audio',
    audioPath: 'audio/vampire-piano.mp3',
  },
];
