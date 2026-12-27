import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaInitPromises?: Map<string, Promise<void>>;
};

export const prisma =
  globalForPrisma.prisma && 'discoveryFeedback' in globalForPrisma.prisma
    ? globalForPrisma.prisma
    : new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

const PRAGMA_STATEMENTS = [
  'PRAGMA busy_timeout = 5000;',
  'PRAGMA foreign_keys = ON;',
];

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "plexId" INTEGER,
    "plexUsername" TEXT,
    "email" TEXT,
    "avatar" TEXT,
    "plexToken" TEXT,
    "role" TEXT NOT NULL DEFAULT 'USER',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`,
  `CREATE TABLE IF NOT EXISTS "Artist" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "foreignArtistId" TEXT NOT NULL,
    "lidarrArtistId" INTEGER,
    "title" TEXT NOT NULL,
    "overview" TEXT,
    "disambiguation" TEXT,
    "images" TEXT,
    "monitored" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'NONE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`,
  `CREATE TABLE IF NOT EXISTS "Album" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "foreignAlbumId" TEXT NOT NULL,
    "lidarrAlbumId" INTEGER,
    "title" TEXT NOT NULL,
    "releaseDate" DATETIME,
    "images" TEXT,
    "trackCount" INTEGER,
    "trackFileCount" INTEGER,
    "monitored" BOOLEAN NOT NULL DEFAULT false,
    "artistId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Album_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS "Request" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "userId" INTEGER NOT NULL,
    "artistId" INTEGER NOT NULL,
    "albumId" INTEGER,
    "qualityProfileId" INTEGER,
    "error" TEXT,
    "decidedAt" DATETIME,
    "decidedBy" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Request_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Request_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Request_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "Album" ("id") ON DELETE SET NULL ON UPDATE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS "Notification" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS "Setting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL
  );`,
  'CREATE UNIQUE INDEX IF NOT EXISTS "User_plexId_key" ON "User"("plexId");',
  'CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");',
  'CREATE INDEX IF NOT EXISTS "User_email_idx" ON "User"("email");',
  'CREATE UNIQUE INDEX IF NOT EXISTS "Artist_foreignArtistId_key" ON "Artist"("foreignArtistId");',
  'CREATE INDEX IF NOT EXISTS "Artist_lidarrArtistId_idx" ON "Artist"("lidarrArtistId");',
  'CREATE UNIQUE INDEX IF NOT EXISTS "Album_foreignAlbumId_key" ON "Album"("foreignAlbumId");',
  'CREATE INDEX IF NOT EXISTS "Album_lidarrAlbumId_idx" ON "Album"("lidarrAlbumId");',
  'CREATE INDEX IF NOT EXISTS "Album_artistId_idx" ON "Album"("artistId");',
  'CREATE INDEX IF NOT EXISTS "Request_userId_status_idx" ON "Request"("userId", "status");',
  'CREATE INDEX IF NOT EXISTS "Request_status_updatedAt_idx" ON "Request"("status", "updatedAt");',
  'CREATE INDEX IF NOT EXISTS "Notification_userId_read_idx" ON "Notification"("userId", "read");',
  `CREATE TABLE IF NOT EXISTS "DiscoveryFeedback" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "foreignArtistId" TEXT NOT NULL,
    "artistName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscoveryFeedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
  );`,
  'CREATE UNIQUE INDEX IF NOT EXISTS "DiscoveryFeedback_userId_foreignArtistId_key" ON "DiscoveryFeedback"("userId", "foreignArtistId");',
  'CREATE INDEX IF NOT EXISTS "DiscoveryFeedback_userId_action_idx" ON "DiscoveryFeedback"("userId", "action");',
  `CREATE TABLE IF NOT EXISTS "ArtistSimilarityCache" (
    "sourceMbid" TEXT NOT NULL PRIMARY KEY,
    "sourceName" TEXT NOT NULL,
    "neighborsJson" TEXT NOT NULL,
    "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`,
  `CREATE TABLE IF NOT EXISTS "ArtistMediaCache" (
    "foreignArtistId" TEXT NOT NULL PRIMARY KEY,
    "artistName" TEXT NOT NULL,
    "deezerArtistId" INTEGER,
    "coverUrl" TEXT,
    "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`,
];

/**
 * Resolves a SQLite `file:` URL to an on-disk file path, mirroring Prisma's
 * relative resolution against `prisma/` (e.g. `file:../data/discoseerr.db`).
 */
export function resolveSqliteFilePath(dbUrl: string | undefined): string | null {
  if (!dbUrl || !dbUrl.startsWith('file:')) return null;
  const rawPath = dbUrl.slice(5).split('?')[0].trim();
  if (!rawPath || rawPath === ':memory:') return null;
  if (path.isAbsolute(rawPath)) return rawPath;
  const prismaRelative = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    'prisma',
    rawPath
  );
  if (rawPath.startsWith('../') || existsSync(/*turbopackIgnore: true*/ prismaRelative)) {
    return prismaRelative;
  }
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), rawPath);
}

interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

const MIGRATION_TABLE_STATEMENT = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "checksum" TEXT NOT NULL,
  "finished_at" DATETIME,
  "migration_name" TEXT NOT NULL,
  "logs" TEXT,
  "rolled_back_at" DATETIME,
  "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
  "applied_steps_count" INTEGER UNSIGNED NOT NULL DEFAULT 0
);`;

const APPLICATION_TABLES = [
  'User',
  'Artist',
  'Album',
  'Request',
  'Notification',
  'Setting',
  'DiscoveryFeedback',
  'ArtistSimilarityCache',
  'ArtistMediaCache',
];

function sqlLiteral(value: string | number): string {
  if (typeof value === 'number') return String(value);
  return `'${value.replaceAll("'", "''")}'`;
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];

    if (lineComment) {
      current += char;
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      current += char;
      if (char === '*' && next === '/') {
        current += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) {
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === '-' && next === '-') {
      current += char + next;
      index += 1;
      lineComment = true;
      continue;
    }
    if (char === '/' && next === '*') {
      current += char + next;
      index += 1;
      blockComment = true;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
      continue;
    }
    if (char === ';') {
      statements.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  statements.push(current);

  return statements
    .map((statement) => statement.trim())
    .filter((statement) =>
      statement
        .replace(/--[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim().length > 0
    );
}

async function readMigrations(): Promise<Migration[]> {
  const directory = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    'prisma',
    'migrations'
  );
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const migrations: Migration[] = [];
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of directories) {
    const bytes = await fs.readFile(path.join(directory, entry.name, 'migration.sql'));
    migrations.push({
      name: entry.name,
      sql: bytes.toString('utf8'),
      checksum: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  return migrations;
}

function migrationRecordSql(migration: Migration, id: string, timestamp: number): string {
  return `INSERT INTO "_prisma_migrations"
    ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
    VALUES (${sqlLiteral(id)}, ${sqlLiteral(migration.checksum)}, ${timestamp},
      ${sqlLiteral(migration.name)}, NULL, NULL, ${timestamp}, 1);`;
}

async function ensureLegacySchema(): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await prisma.$executeRawUnsafe(statement);
  }
  const columns = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("Request");'
  );
  if (!columns.some((column) => column.name === 'qualityProfileId')) {
    await prisma.$executeRawUnsafe(
      'ALTER TABLE "Request" ADD COLUMN "qualityProfileId" INTEGER;'
    );
  }
}

async function hasApplicationTables(): Promise<boolean> {
  const names = APPLICATION_TABLES.map(sqlLiteral).join(', ');
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${names});`
  );
  return rows.length > 0;
}

async function applyMigrations(): Promise<void> {
  const migrations = await readMigrations();
  if (migrations.length === 0) {
    await ensureLegacySchema();
    return;
  }

  await prisma.$executeRawUnsafe(MIGRATION_TABLE_STATEMENT);
  const rows = await prisma.$queryRawUnsafe<
    Array<{ migration_name: string; checksum: string; rolled_back_at: unknown }>
  >('SELECT migration_name, checksum, rolled_back_at FROM _prisma_migrations;');
  const applied = new Map(
    rows
      .filter((row) => row.rolled_back_at === null)
      .map((row) => [row.migration_name, row.checksum])
  );

  // Databases created by the former bootstrap have tables but no migration
  // ledger. Baseline the initial migration after bringing them up to date.
  if ((await hasApplicationTables()) && !applied.has(migrations[0].name)) {
    await ensureLegacySchema();
    await prisma.$executeRawUnsafe(
      migrationRecordSql(migrations[0], randomUUID(), Date.now())
    );
    applied.set(migrations[0].name, migrations[0].checksum);
  }

  for (const migration of migrations) {
    const existingChecksum = applied.get(migration.name);
    if (existingChecksum) {
      if (existingChecksum !== migration.checksum) {
        throw new Error(`Migration ${migration.name} has changed after being applied`);
      }
      continue;
    }

    const id = randomUUID();
    const timestamp = Date.now();
    await prisma.$transaction(async (tx) => {
      for (const statement of splitSqlStatements(migration.sql)) {
        await tx.$executeRawUnsafe(statement);
      }
      await tx.$executeRawUnsafe(migrationRecordSql(migration, id, timestamp));
    });
    applied.set(migration.name, migration.checksum);
  }

  // Keep compatibility with databases created by older standalone images.
  await ensureLegacySchema();
}

/**
 * Ensures SQLite migrations, tables, indexes, and busy_timeout are initialized.
 * Deliberately avoids WAL mode because fuse.sshfs does not support -shm mmap.
 */
export async function ensureDbInitialized(): Promise<void> {
  const dbKey = `${process.env.DATABASE_URL ?? 'default'}::v3`;
  if (!globalForPrisma.prismaInitPromises) {
    globalForPrisma.prismaInitPromises = new Map();
  }

  let initPromise = globalForPrisma.prismaInitPromises.get(dbKey);
  if (!initPromise) {
    initPromise = (async () => {
      for (const pragma of PRAGMA_STATEMENTS) {
        await prisma.$queryRawUnsafe(pragma);
      }
      await applyMigrations();
      const sqliteFile = resolveSqliteFilePath(process.env.DATABASE_URL);
      if (sqliteFile) {
        const dir = path.dirname(sqliteFile);
        const sysTmp = path.resolve(os.tmpdir());
        if (dir !== '/' && dir !== sysTmp && dir !== '/tmp' && dir !== '/var/tmp' && dir !== process.cwd()) {
          await fs.chmod(dir, 0o700).catch(() => {});
        }
        await fs.chmod(sqliteFile, 0o600).catch(() => {});
      }
    })().catch((err) => {
      globalForPrisma.prismaInitPromises?.delete(dbKey);
      throw err;
    });
    globalForPrisma.prismaInitPromises.set(dbKey, initPromise);
  }

  return initPromise;
}
