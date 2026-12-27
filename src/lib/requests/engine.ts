import type { Prisma, User } from '@prisma/client';
import { ensureDbInitialized, prisma } from '@/lib/db';
import { sanitizeUser } from '@/lib/auth/session';
import { lidarrClient } from '@/lib/lidarr/client';
import type { LidarrQualityProfile } from '@/lib/lidarr/types';
import { formatRequestErrorForRole, safeErrorMessage } from '@/lib/security';
import { getSettings } from '@/lib/settings';
import { getUserQuota, type QuotaStatus } from '@/lib/requests/quota';

export { getUserQuota, type QuotaStatus };

export class ValidationError extends Error {
  readonly status = 400;
}

export class NotFoundError extends Error {
  readonly status = 404;
}

export class ConflictError extends Error {
  readonly status = 409;
}

export class QuotaExceededError extends Error {
  readonly status = 429;
  readonly quota: QuotaStatus;
  constructor(quota: QuotaStatus) {
    super(`Weekly request quota exceeded (${quota.used}/${quota.limit} in last ${quota.days} days).`);
    this.quota = quota;
  }
}

export type HydratedRequest = Prisma.RequestGetPayload<{
  include: {
    user: true;
    artist: true;
    album: true;
  };
}>;

export function serializeRequest(
  r: HydratedRequest,
  viewerRole: 'USER' | 'ADMIN' = 'ADMIN'
) {
  return {
    id: r.id,
    type: r.type,
    qualityProfileId: r.qualityProfileId,
    status: r.status,
    error: formatRequestErrorForRole(r.error, viewerRole),
    decidedAt: r.decidedAt,
    decidedBy: r.decidedBy,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    user: sanitizeUser(r.user),
    artist: {
      id: r.artist.id,
      foreignArtistId: r.artist.foreignArtistId,
      lidarrArtistId: r.artist.lidarrArtistId,
      title: r.artist.title,
      overview: r.artist.overview,
      disambiguation: r.artist.disambiguation,
      images: r.artist.images,
      monitored: r.artist.monitored,
      status: r.artist.status,
    },
    album: r.album
      ? {
          id: r.album.id,
          foreignAlbumId: r.album.foreignAlbumId,
          lidarrAlbumId: r.album.lidarrAlbumId,
          title: r.album.title,
          releaseDate: r.album.releaseDate,
          images: r.album.images,
          trackCount: r.album.trackCount,
          trackFileCount: r.album.trackFileCount,
          monitored: r.album.monitored,
        }
      : null,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pushRequestToLidarr(requestId: number): Promise<void> {
  const req = await prisma.request.findUnique({
    where: { id: requestId },
    include: { artist: true, album: true },
  });
  if (!req) {
    throw new NotFoundError('Request not found');
  }

  const backoffMs = process.env.VITEST ? 20 : 500;

  try {
    const [defaults, libraryArtists, qualityProfiles] = await Promise.all([
      lidarrClient.resolveDefaults(),
      lidarrClient.getLibraryArtists(),
      lidarrClient.getQualityProfiles().catch(() => [] as LidarrQualityProfile[]),
    ]);

    // A quality profile chosen at request time wins — but only while it still
    // exists in Lidarr; a profile deleted after the request was made falls
    // back to the app default instead of failing the push.
    const requestedProfileId =
      req.qualityProfileId != null &&
      qualityProfiles.some((q) => q.id === req.qualityProfileId)
        ? req.qualityProfileId
        : null;
    const qualityProfileId = requestedProfileId ?? defaults.qualityProfileId;

    // Quality profiles are artist-scoped in Lidarr — there is no per-album
    // profile. When the requester chose one and the artist already exists,
    // honoring the choice means syncing it onto the existing artist. The
    // live artist resource is compared first (the library snapshot does not
    // carry qualityProfileId) so an unchanged profile causes no PUT.
    const syncExistingArtist = async (artist: {
      id?: number;
      monitored: boolean;
    }): Promise<void> => {
      if (typeof artist.id !== 'number' || artist.id <= 0) return;
      const patch: { monitored?: boolean; qualityProfileId?: number } = {};
      if (!artist.monitored) patch.monitored = true;
      if (requestedProfileId !== null) {
        const live = await lidarrClient.getArtistById(artist.id).catch(() => null);
        if (!live || live.qualityProfileId !== requestedProfileId) {
          patch.qualityProfileId = requestedProfileId;
        }
      }
      if (patch.monitored !== undefined || patch.qualityProfileId !== undefined) {
        await lidarrClient.updateArtist(artist.id, patch);
      }
    };

    const existingArtist = libraryArtists.find(
      (a) =>
        a.foreignArtistId === req.artist.foreignArtistId &&
        typeof a.id === 'number' &&
        a.id > 0
    );

    if (req.type === 'ARTIST') {
      if (!existingArtist || !existingArtist.id) {
        const created = await lidarrClient.addArtist({
          artistName: req.artist.title,
          foreignArtistId: req.artist.foreignArtistId,
          qualityProfileId,
          metadataProfileId: defaults.metadataProfileId,
          rootFolderPath: defaults.rootFolderPath,
          monitored: true,
          monitorMode: 'all',
          searchForMissingAlbums: true,
        });

        await prisma.artist.update({
          where: { id: req.artist.id },
          data: {
            lidarrArtistId: created.id ?? null,
            monitored: true,
            status: 'REQUESTED',
          },
        });
      } else {
        await syncExistingArtist(existingArtist);
        const albums = await lidarrClient.getArtistAlbums(existingArtist.id);
        const unmonitoredIds = albums
          .filter((a) => typeof a.id === 'number' && a.id > 0 && !a.monitored)
          .map((a) => a.id!);

        if (unmonitoredIds.length > 0) {
          await lidarrClient.setAlbumsMonitored(unmonitoredIds, true);
        }
        await lidarrClient.triggerArtistSearch(existingArtist.id);

        await prisma.artist.update({
          where: { id: req.artist.id },
          data: {
            lidarrArtistId: existingArtist.id,
            monitored: true,
            status: 'REQUESTED',
          },
        });
      }
      return;
    }

    if (req.type === 'ALBUM') {
      if (!req.album) {
        throw new Error('Album reference missing on ALBUM request');
      }

      if (!existingArtist || !existingArtist.id) {
        const created = await lidarrClient.addArtist({
          artistName: req.artist.title,
          foreignArtistId: req.artist.foreignArtistId,
          qualityProfileId,
          metadataProfileId: defaults.metadataProfileId,
          rootFolderPath: defaults.rootFolderPath,
          monitored: true,
          monitorMode: 'none',
          albumsToMonitor: [req.album.foreignAlbumId],
          searchForMissingAlbums: true,
        });

        await prisma.artist.update({
          where: { id: req.artist.id },
          data: {
            lidarrArtistId: created.id ?? null,
            monitored: true,
            status: 'REQUESTED',
          },
        });

        if (created.id && created.id > 0) {
          let foundAlbum = undefined;
          for (let attempt = 0; attempt < 3; attempt++) {
            const albums = await lidarrClient.getArtistAlbums(created.id);
            foundAlbum = albums.find(
              (a) => a.foreignAlbumId === req.album!.foreignAlbumId
            );
            if (foundAlbum) break;
            if (attempt < 2) await sleep(backoffMs);
          }

          if (!foundAlbum?.id) {
            // albumsToMonitor did not stick for this artist — add the album
            // explicitly so the request cannot silently stall as APPROVED
            // with no Lidarr album behind it.
            const added = await lidarrClient
              .addAlbum({
                foreignAlbumId: req.album.foreignAlbumId,
                title: req.album.title,
                artistForeignId: req.artist.foreignArtistId,
                artistName: req.artist.title,
                qualityProfileId,
                metadataProfileId: defaults.metadataProfileId,
                rootFolderPath: defaults.rootFolderPath,
                monitored: true,
                searchForNewAlbum: true,
              })
              .catch(() => null);
            if (added?.id) {
              foundAlbum = added;
            }
          }

          if (foundAlbum?.id) {
            const wasMonitored = Boolean(foundAlbum.monitored);
            if (!wasMonitored) {
              await lidarrClient.setAlbumsMonitored([foundAlbum.id], true);
              await lidarrClient.triggerAlbumsSearch([foundAlbum.id]);
            }

            await prisma.album.update({
              where: { id: req.album.id },
              data: {
                lidarrAlbumId: foundAlbum.id,
                trackCount: foundAlbum.statistics?.trackCount ?? req.album.trackCount,
                trackFileCount: foundAlbum.statistics?.trackFileCount ?? 0,
                monitored: true,
              },
            });
          }
        }
        return;
      }

      // Path 3: Artist already exists in Lidarr
      await syncExistingArtist(existingArtist);

      await prisma.artist.update({
        where: { id: req.artist.id },
        data: {
          lidarrArtistId: existingArtist.id,
          monitored: true,
        },
      });

      let artistAlbums = await lidarrClient.getArtistAlbums(existingArtist.id);
      let lidarrAlbum = artistAlbums.find(
        (a) => a.foreignAlbumId === req.album!.foreignAlbumId
      );

      if (!lidarrAlbum) {
        await lidarrClient.triggerRefreshArtist(existingArtist.id);
        await sleep(backoffMs);
        artistAlbums = await lidarrClient.getArtistAlbums(existingArtist.id);
        lidarrAlbum = artistAlbums.find(
          (a) => a.foreignAlbumId === req.album!.foreignAlbumId
        );
      }

      let albumAddedViaApi = false;
      if (!lidarrAlbum?.id) {
        // The album is not enumerated under this artist in Lidarr. A metadata
        // refresh can never fix this for Lidarr's "Various Artists" entry —
        // its album list only ever contains releases that were explicitly
        // added, so compilations requested by release-group id must be added
        // via POST /api/v1/album (Lidarr's own Add Album flow). Lidarr then
        // resolves the metadata itself from the MBz release-group id and
        // attaches it to the existing artist.
        const added = await lidarrClient.addAlbum({
          foreignAlbumId: req.album.foreignAlbumId,
          title: req.album.title,
          artistForeignId: existingArtist.foreignArtistId,
          artistName: existingArtist.artistName,
          qualityProfileId,
          metadataProfileId: defaults.metadataProfileId,
          rootFolderPath: defaults.rootFolderPath,
          monitored: true,
          searchForNewAlbum: true,
        });
        albumAddedViaApi = true;
        lidarrAlbum = added;
      }

      if (!lidarrAlbum?.id) {
        throw new Error(
          `Album "${req.album.title}" could not be added under artist "${req.artist.title}" in Lidarr.`
        );
      }

      const trackCount = lidarrAlbum.statistics?.trackCount ?? 0;
      const trackFileCount = lidarrAlbum.statistics?.trackFileCount ?? 0;

      if (trackCount > 0 && trackFileCount >= trackCount) {
        await prisma.$transaction([
          prisma.album.update({
            where: { id: req.album.id },
            data: {
              lidarrAlbumId: lidarrAlbum.id,
              trackCount,
              trackFileCount,
              monitored: true,
            },
          }),
          prisma.artist.update({
            where: { id: req.artist.id },
            data: { status: 'IN_LIBRARY' },
          }),
          prisma.request.update({
            where: { id: req.id },
            data: { status: 'COMPLETED', error: null },
          }),
          prisma.notification.create({
            data: {
              userId: req.userId,
              type: 'COMPLETED',
              message: `"${req.album.title}" by ${req.artist.title} is already available in library.`,
            },
          }),
        ]);
        return;
      }

      await lidarrClient.setAlbumsMonitored([lidarrAlbum.id], true);
      if (!albumAddedViaApi) {
        // addAlbum already queued the album search via addOptions.searchForNewAlbum
        await lidarrClient.triggerAlbumsSearch([lidarrAlbum.id]);
      }

      await prisma.album.update({
        where: { id: req.album.id },
        data: {
          lidarrAlbumId: lidarrAlbum.id,
          trackCount: lidarrAlbum.statistics?.trackCount ?? req.album.trackCount,
          trackFileCount,
          monitored: true,
        },
      });
    }
  } catch (err) {
    const settings = await getSettings().catch(() => null);
    const errorMessage = safeErrorMessage(
      err,
      'Unknown error pushing request to Lidarr',
      [settings?.lidarrApiKey, settings?.plexToken]
    );

    await prisma.request.update({
      where: { id: req.id },
      data: {
        status: 'FAILED',
        error: errorMessage,
      },
    });

    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
    const subject =
      req.type === 'ALBUM' && req.album
        ? `${req.album.title} (${req.artist.title})`
        : req.artist.title;

    if (admins.length > 0) {
      await prisma.notification.createMany({
        data: admins.map((admin) => ({
          userId: admin.id,
          type: 'INFO',
          message: `Lidarr push failed for ${subject}: ${errorMessage}`,
        })),
      });
    }
  }
}

export async function createMusicRequest(input: {
  user: User;
  type: string;
  foreignArtistId?: string;
  foreignAlbumId?: string;
  qualityProfileId?: number;
}) {
  await ensureDbInitialized();

  const reqType = input.type?.toUpperCase();
  if (reqType !== 'ARTIST' && reqType !== 'ALBUM') {
    throw new ValidationError('type must be ARTIST or ALBUM');
  }

  // Validate a requester-chosen quality profile against Lidarr and persist
  // it on the request row. PENDING requests must remember the choice until
  // an admin approves (possibly days later); a profile deleted in between
  // silently falls back to the app default at push time.
  let chosenQualityProfileId: number | null = null;
  const requestedProfileId = input.qualityProfileId;
  if (requestedProfileId !== undefined && requestedProfileId !== null) {
    if (!Number.isInteger(requestedProfileId)) {
      throw new ValidationError('qualityProfileId must be an integer');
    }
    const profiles = await lidarrClient.getQualityProfiles();
    if (!profiles.some((p) => p.id === requestedProfileId)) {
      throw new ValidationError('Unknown Lidarr quality profile');
    }
    chosenQualityProfileId = requestedProfileId;
  }

  const quotaBefore = await getUserQuota(input.user.id, input.user.role);
  if (!quotaBefore.bypass && quotaBefore.used >= quotaBefore.limit) {
    throw new QuotaExceededError(quotaBefore);
  }

  let dbArtistId: number;
  let dbAlbumId: number | null = null;

  if (reqType === 'ARTIST') {
    const mbzArtistId = input.foreignArtistId?.trim() || '';
    if (!mbzArtistId) {
      throw new ValidationError('foreignArtistId is required for ARTIST requests');
    }

    const detail = await lidarrClient.getArtistDetailByMbzId(mbzArtistId);
    if (!detail) {
      throw new NotFoundError('Artist not found in Lidarr metadata');
    }

    const tc = detail.artist.statistics?.trackCount ?? 0;
    const tfc = detail.artist.statistics?.trackFileCount ?? 0;
    if (tc > 0 && tfc >= tc) {
      throw new ConflictError('Artist is already available in library');
    }

    const upsertedArtist = await prisma.artist.upsert({
      where: { foreignArtistId: detail.artist.foreignArtistId },
      update: {
        lidarrArtistId: detail.artist.id ?? undefined,
        title: detail.artist.artistName,
        overview: detail.artist.overview ?? undefined,
        disambiguation: detail.artist.disambiguation ?? undefined,
        images: JSON.stringify(detail.artist.images ?? []),
        monitored: Boolean(detail.artist.monitored),
      },
      create: {
        foreignArtistId: detail.artist.foreignArtistId,
        lidarrArtistId: detail.artist.id ?? null,
        title: detail.artist.artistName,
        overview: detail.artist.overview ?? null,
        disambiguation: detail.artist.disambiguation ?? null,
        images: JSON.stringify(detail.artist.images ?? []),
        monitored: Boolean(detail.artist.monitored),
        status: detail.inLibrary ? 'REQUESTED' : 'NONE',
      },
    });

    const duplicate = await prisma.request.findFirst({
      where: {
        type: 'ARTIST',
        artistId: upsertedArtist.id,
        status: { in: ['PENDING', 'APPROVED'] },
      },
    });
    if (duplicate) {
      throw new ConflictError('An active request for this artist already exists');
    }

    dbArtistId = upsertedArtist.id;
  } else {
    const mbzAlbumId = input.foreignAlbumId?.trim() || '';
    if (!mbzAlbumId) {
      throw new ValidationError('foreignAlbumId is required for ALBUM requests');
    }

    const detail = await lidarrClient.getAlbumDetailByMbzId(mbzAlbumId);
    if (!detail) {
      throw new NotFoundError('Album not found in Lidarr metadata');
    }

    const tc = detail.album.statistics?.trackCount ?? 0;
    const tfc = detail.album.statistics?.trackFileCount ?? 0;
    if (tc > 0 && tfc >= tc) {
      throw new ConflictError('Album is already available in library');
    }

    const artistForeignId =
      detail.artist?.foreignArtistId || input.foreignArtistId?.trim() || '';
    if (!artistForeignId) {
      throw new ValidationError('Parent artist MusicBrainz ID could not be resolved');
    }

    const upsertedArtist = await prisma.artist.upsert({
      where: { foreignArtistId: artistForeignId },
      update: {
        lidarrArtistId: detail.artist?.id ?? undefined,
        title: detail.artist?.artistName ?? undefined,
        images: detail.artist?.images ? JSON.stringify(detail.artist.images) : undefined,
      },
      create: {
        foreignArtistId: artistForeignId,
        lidarrArtistId: detail.artist?.id ?? null,
        title: detail.artist?.artistName ?? 'Unknown Artist',
        overview: detail.artist?.overview ?? null,
        disambiguation: detail.artist?.disambiguation ?? null,
        images: JSON.stringify(detail.artist?.images ?? []),
        monitored: Boolean(detail.artist?.monitored),
        status: detail.artist?.id ? 'REQUESTED' : 'NONE',
      },
    });

    const upsertedAlbum = await prisma.album.upsert({
      where: { foreignAlbumId: detail.album.foreignAlbumId },
      update: {
        lidarrAlbumId: detail.album.id ?? undefined,
        title: detail.album.title,
        releaseDate: detail.album.releaseDate ? new Date(detail.album.releaseDate) : undefined,
        images: JSON.stringify(detail.album.images ?? []),
        trackCount: detail.album.statistics?.trackCount ?? undefined,
        trackFileCount: detail.album.statistics?.trackFileCount ?? undefined,
        monitored: Boolean(detail.album.monitored),
        artistId: upsertedArtist.id,
      },
      create: {
        foreignAlbumId: detail.album.foreignAlbumId,
        lidarrAlbumId: detail.album.id ?? null,
        title: detail.album.title,
        releaseDate: detail.album.releaseDate ? new Date(detail.album.releaseDate) : null,
        images: JSON.stringify(detail.album.images ?? []),
        trackCount: detail.album.statistics?.trackCount ?? null,
        trackFileCount: detail.album.statistics?.trackFileCount ?? null,
        monitored: Boolean(detail.album.monitored),
        artistId: upsertedArtist.id,
      },
    });

    const duplicate = await prisma.request.findFirst({
      where: {
        type: 'ALBUM',
        albumId: upsertedAlbum.id,
        status: { in: ['PENDING', 'APPROVED'] },
      },
    });
    if (duplicate) {
      throw new ConflictError('An active request for this album already exists');
    }

    dbArtistId = upsertedArtist.id;
    dbAlbumId = upsertedAlbum.id;
  }

  const settings = await getSettings();
  const shouldAutoApprove = settings.autoApprove || input.user.role === 'ADMIN';

  const created = await prisma.request.create({
    data: {
      type: reqType,
      status: shouldAutoApprove ? 'APPROVED' : 'PENDING',
      userId: input.user.id,
      artistId: dbArtistId,
      albumId: dbAlbumId,
      qualityProfileId: chosenQualityProfileId,
      decidedAt: shouldAutoApprove ? new Date() : null,
      decidedBy: shouldAutoApprove && input.user.role === 'ADMIN' ? input.user.id : null,
    },
  });

  if (shouldAutoApprove) {
    await pushRequestToLidarr(created.id);
  }

  const hydrated = await prisma.request.findUniqueOrThrow({
    where: { id: created.id },
    include: { user: true, artist: true, album: true },
  });

  const quota = await getUserQuota(input.user.id, input.user.role);
  return {
    request: serializeRequest(hydrated, input.user.role === 'ADMIN' ? 'ADMIN' : 'USER'),
    quota,
  };
}

export async function decideRequest(input: {
  adminUser: User;
  requestId: number;
  action: 'approve' | 'decline';
}) {
  await ensureDbInitialized();
  const req = await prisma.request.findUnique({
    where: { id: input.requestId },
    include: { user: true, artist: true, album: true },
  });
  if (!req) {
    throw new NotFoundError('Request not found');
  }

  const subject =
    req.type === 'ALBUM' && req.album
      ? `"${req.album.title}" by ${req.artist.title}`
      : req.artist.title;

  if (input.action === 'approve') {
    if (req.status !== 'PENDING' && req.status !== 'FAILED') {
      throw new ConflictError(`Cannot approve request with status ${req.status}`);
    }

    await prisma.request.update({
      where: { id: req.id },
      data: {
        status: 'APPROVED',
        error: null,
        decidedAt: new Date(),
        decidedBy: input.adminUser.id,
      },
    });

    if (req.userId !== input.adminUser.id) {
      await prisma.notification.create({
        data: {
          userId: req.userId,
          type: 'REQUEST_APPROVED',
          message: `Your request for ${subject} was approved.`,
        },
      });
    }

    await pushRequestToLidarr(req.id);
  } else {
    if (req.status === 'DECLINED' || req.status === 'COMPLETED') {
      throw new ConflictError(`Cannot decline request with status ${req.status}`);
    }

    await prisma.request.update({
      where: { id: req.id },
      data: {
        status: 'DECLINED',
        decidedAt: new Date(),
        decidedBy: input.adminUser.id,
      },
    });

    if (req.type === 'ALBUM' && req.album?.lidarrAlbumId) {
      await lidarrClient
        .setAlbumsMonitored([req.album.lidarrAlbumId], false)
        .catch(() => {});
      await prisma.album.update({
        where: { id: req.album.id },
        data: { monitored: false },
      });
    } else if (req.type === 'ARTIST' && req.artist.lidarrArtistId) {
      await lidarrClient
        .updateArtistMonitored(req.artist.lidarrArtistId, false)
        .catch(() => {});
      await prisma.artist.update({
        where: { id: req.artist.id },
        data: { monitored: false },
      });
    }

    await prisma.notification.create({
      data: {
        userId: req.userId,
        type: 'DECLINED',
        message: `Your request for ${subject} was declined.`,
      },
    });
  }

  const updated = await prisma.request.findUniqueOrThrow({
    where: { id: req.id },
    include: { user: true, artist: true, album: true },
  });
  return serializeRequest(updated, 'ADMIN');
}
