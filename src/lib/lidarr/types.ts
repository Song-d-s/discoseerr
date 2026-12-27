export interface LidarrImage {
  coverType: string;
  url?: string;
  remoteUrl?: string;
}

export interface LidarrStatistics {
  albumCount?: number;
  trackFileCount?: number;
  trackCount?: number;
  totalTrackCount?: number;
  sizeOnDisk?: number;
  percentOfTracks?: number;
}

export interface LidarrAlbumResource {
  id?: number;
  title: string;
  foreignAlbumId: string;
  artistId?: number;
  disambiguation?: string;
  overview?: string;
  releaseDate?: string;
  albumType?: string;
  secondaryTypes?: string[];
  images?: LidarrImage[];
  monitored: boolean;
  anyReleaseOk?: boolean;
  profileId?: number;
  duration?: number;
  artist?: LidarrArtistResource;
  statistics?: LidarrStatistics;
  releases?: LidarrReleaseResource[];
  media?: LidarrMediumResource[];
  addOptions?: {
    searchForNewAlbum?: boolean;
  };
}

export interface LidarrArtistResource {
  id?: number;
  artistName: string;
  foreignArtistId: string;
  overview?: string;
  disambiguation?: string;
  artistType?: string;
  genres?: string[];
  images?: LidarrImage[];
  monitored: boolean;
  qualityProfileId?: number;
  metadataProfileId?: number;
  rootFolderPath?: string;
  path?: string;
  albumFolder?: boolean;
  statistics?: LidarrStatistics;
  albums?: LidarrAlbumResource[];
  addOptions?: {
    monitor?: string;
    searchForMissingAlbums?: boolean;
    albumsToMonitor?: string[];
  };
}

export interface LidarrQualityProfile {
  id: number;
  name: string;
}

export interface LidarrMetadataProfile {
  id: number;
  name: string;
}

export interface LidarrRootFolder {
  id: number;
  path: string;
  accessible?: boolean;
  freeSpace?: number;
}

export interface LidarrQueueRecord {
  id: number;
  artistId?: number;
  albumId?: number;
  title?: string;
  status?: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  size?: number;
  sizeleft?: number;
  timeleft?: string;
  estimatedCompletionTime?: string;
  artist?: LidarrArtistResource;
  album?: LidarrAlbumResource;
}

export interface LidarrQueueResponse {
  page: number;
  pageSize: number;
  totalRecords: number;
  records: LidarrQueueRecord[];
}

export interface LidarrSystemStatus {
  appName?: string;
  version: string;
  instanceName?: string;
}

export type MediaAvailability =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'DOWNLOADING'
  | 'REQUESTED'
  | 'PENDING'
  | 'FAILED'
  | 'DECLINED'
  | 'NONE';

export interface LidarrMediumResource {
  mediumNumber: number;
  mediumName?: string;
  mediumFormat?: string;
}

export interface LidarrReleaseResource {
  id?: number;
  albumId?: number;
  foreignReleaseId: string;
  title?: string;
  status?: string;
  duration?: number;
  trackCount?: number;
  mediumCount?: number;
  media?: LidarrMediumResource[];
  disambiguation?: string;
  country?: string[];
  format?: string;
  monitored?: boolean;
}

export interface LidarrTrackResource {
  id?: number;
  artistId?: number;
  albumId?: number;
  trackFileId?: number;
  foreignTrackId?: string;
  foreignRecordingId?: string;
  trackNumber?: string;
  absoluteTrackNumber?: number;
  mediumNumber?: number;
  title: string;
  duration?: number;
  explicit?: boolean;
  hasFile?: boolean;
}

export interface LidarrUnifiedSearchItem {
  id?: number;
  foreignId?: string;
  artist?: LidarrArtistResource;
  album?: LidarrAlbumResource;
}

export interface AlbumTrackItem {
  id: string;
  position: number;
  trackNumber: string;
  mediumNumber: number;
  title: string;
  durationMs: number | null;
  explicit: boolean;
  hasFile: boolean | null;
}

export interface AlbumMediumItem {
  mediumNumber: number;
  name: string | null;
  format: string | null;
}
