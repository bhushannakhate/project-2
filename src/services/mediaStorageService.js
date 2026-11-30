import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
  InvalidImageError,
  normalizeImageBuffer,
} from "../models/imageValidation.js";
import { MEDIA_KINDS } from "../models/mediaValidation.js";

const UPLOAD_URL_TTL_MS = 10 * 60 * 1000;
const DOWNLOAD_URL_TTL_MS = 5 * 60 * 1000;

function creationReference(firestore, userId, creationId) {
  return firestore
    .collection("users")
    .doc(userId)
    .collection("creations")
    .doc(creationId);
}

function sessionCollection(firestore, userId) {
  return firestore
    .collection("users")
    .doc(userId)
    .collection("mediaUploadSessions");
}

function mediaPath(userId, creationId, mediaKind, uploadId) {
  return `users/${userId}/creations/${creationId}/${mediaKind}/${uploadId}`;
}

async function createMediaUploadSession(
  firestore,
  userId,
  creationId,
  mediaKind,
  { contentType, sizeBytes },
) {
  const uploadId = randomUUID();
  const expiresAt = new Date(Date.now() + UPLOAD_URL_TTL_MS);
  const stagingPath = `staging/${userId}/${creationId}/${uploadId}`;
  const session = {
    creationId,
    mediaKind,
    contentType,
    sizeBytes,
    stagingPath,
    status: "pending",
    expiresAt: Timestamp.fromDate(expiresAt),
    createdAt: FieldValue.serverTimestamp(),
  };

  const sessionReference = sessionCollection(firestore, userId).doc(uploadId);
  await sessionReference.set(session);
  return { uploadId, expiresAt, stagingPath, sessionReference };
}

export async function createMediaUpload(
  firestore,
  bucket,
  userId,
  creationId,
  mediaKind,
  uploadDetails,
) {
  const { uploadId, expiresAt, stagingPath, sessionReference } =
    await createMediaUploadSession(
      firestore,
      userId,
      creationId,
      mediaKind,
      uploadDetails,
    );
  const { contentType } = uploadDetails;
  try {
    const emulatorHost = process.env.STORAGE_EMULATOR_HOST;
    const [signedUrl] = emulatorHost
      ? [
          `${emulatorHost}/v0/b/${encodeURIComponent(bucket.name)}/o?uploadType=media&name=${encodeURIComponent(stagingPath)}`,
        ]
      : await bucket.file(stagingPath).getSignedUrl({
          version: "v4",
          action: "write",
          expires: expiresAt,
          contentType,
        });
    return {
      uploadId,
      uploadUrl: signedUrl,
      method: emulatorHost ? "POST" : "PUT",
      headers: { "Content-Type": contentType },
      expiresAt: expiresAt.toISOString(),
    };
  } catch (error) {
    await sessionReference.delete();
    throw error;
  }
}

export async function stageMediaUploadBuffer(
  firestore,
  bucket,
  userId,
  creationId,
  mediaKind,
  contentType,
  buffer,
) {
  const { uploadId, stagingPath, sessionReference } =
    await createMediaUploadSession(firestore, userId, creationId, mediaKind, {
      contentType,
      sizeBytes: buffer.length,
    });
  const stagedFile = bucket.file(stagingPath);

  try {
    await stagedFile.save(buffer, {
      resumable: false,
      metadata: {
        contentType,
        cacheControl: "private, no-store",
      },
    });
  } catch (error) {
    const cleanupResults = await Promise.allSettled([
      stagedFile.delete({ ignoreNotFound: true }),
      sessionReference.delete(),
    ]);
    const cleanupErrors = cleanupResults
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (cleanupErrors.length) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "Media upload staging and cleanup both failed.",
        { cause: error },
      );
    }
    throw error;
  }

  return { uploadId };
}

export async function completeMediaUpload(
  firestore,
  bucket,
  userId,
  creationId,
  uploadId,
  { importedFrom } = {},
) {
  if (!/^[\da-f-]{36}$/i.test(uploadId)) return null;

  const sessionReference = sessionCollection(firestore, userId).doc(uploadId);
  const sessionSnapshot = await sessionReference.get();
  if (!sessionSnapshot.exists) return null;
  const session = sessionSnapshot.data();
  if (
    session.creationId !== creationId ||
    !MEDIA_KINDS.has(session.mediaKind)
  ) {
    return null;
  }
  if (session.status === "completed" && session.mediaReference) {
    return session.mediaReference;
  }
  if (session.expiresAt.toDate() <= new Date()) {
    await bucket.file(session.stagingPath).delete({ ignoreNotFound: true });
    await sessionReference.delete();
    return null;
  }

  const stagedFile = bucket.file(session.stagingPath);
  const [exists] = await stagedFile.exists();
  if (!exists) return null;

  const [metadata] = await stagedFile.getMetadata();
  const actualSize = Number(metadata.size);
  if (
    actualSize !== session.sizeBytes ||
    metadata.contentType !== session.contentType
  ) {
    await stagedFile.delete({ ignoreNotFound: true });
    await sessionReference.delete();
    return null;
  }

  let normalizedImage;
  if (
    session.mediaKind === "sourceImage" ||
    session.mediaKind === "outputImage"
  ) {
    const [imageBuffer] = await stagedFile.download();
    try {
      normalizedImage = await normalizeImageBuffer(
        imageBuffer,
        session.contentType,
      );
    } catch (error) {
      if (!(error instanceof InvalidImageError)) throw error;
      await stagedFile.delete({ ignoreNotFound: true });
      await sessionReference.delete();
      return null;
    }
  }

  const objectPath = mediaPath(userId, creationId, session.mediaKind, uploadId);
  const destination = bucket.file(objectPath);
  const finalContentType = normalizedImage?.contentType ?? session.contentType;
  const finalSizeBytes = normalizedImage?.sizeBytes ?? actualSize;
  const finalMetadata = {
    contentType: finalContentType,
    cacheControl: "private, no-store",
    metadata: {
      ownerUid: userId,
      creationId,
      mediaKind: session.mediaKind,
    },
  };
  if (normalizedImage) {
    await destination.save(normalizedImage.buffer, {
      resumable: false,
      metadata: finalMetadata,
    });
  } else {
    await stagedFile.copy(destination);
    await destination.setMetadata(finalMetadata);
  }

  const reference = {
    objectPath,
    contentType: finalContentType,
    sizeBytes: finalSizeBytes,
    ...(importedFrom ? { importedFrom } : {}),
    ...(normalizedImage
      ? { width: normalizedImage.width, height: normalizedImage.height }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  const creation = creationReference(firestore, userId, creationId);
  const existingCreation = await creation.get();
  if (!existingCreation.exists || existingCreation.data().isDeleted) {
    await destination.delete({ ignoreNotFound: true });
    await stagedFile.delete({ ignoreNotFound: true });
    await sessionReference.delete();
    return null;
  }

  const previous = existingCreation.data().media?.[session.mediaKind];
  try {
    await creation.update({
      [`media.${session.mediaKind}`]: reference,
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (error) {
    await destination.delete({ ignoreNotFound: true });
    throw error;
  }

  if (
    previous?.objectPath &&
    previous.objectPath.startsWith(
      `users/${userId}/creations/${creationId}/${session.mediaKind}/`,
    )
  ) {
    await bucket.file(previous.objectPath).delete({ ignoreNotFound: true });
  }

  await stagedFile.delete({ ignoreNotFound: true });
  await sessionReference.delete();
  return reference;
}

export async function discardMediaUpload(firestore, bucket, userId, uploadId) {
  if (!/^[\da-f-]{36}$/i.test(uploadId)) return;

  const sessionReference = sessionCollection(firestore, userId).doc(uploadId);
  const sessionSnapshot = await sessionReference.get();
  if (!sessionSnapshot.exists) return;
  const session = sessionSnapshot.data();
  await bucket.file(session.stagingPath).delete({ ignoreNotFound: true });
  await sessionReference.delete();
}

export async function createMediaDownloadUrl(
  bucket,
  userId,
  creationId,
  mediaKind,
  creation,
  ttlMs = DOWNLOAD_URL_TTL_MS,
  downloadFilename,
) {
  if (!MEDIA_KINDS.has(mediaKind)) return null;
  const reference = creation.media?.[mediaKind];
  const expectedPrefix = `users/${userId}/creations/${creationId}/${mediaKind}/`;
  if (!reference?.objectPath?.startsWith(expectedPrefix)) return null;

  const expiresAt = new Date(Date.now() + ttlMs);
  const file = bucket.file(reference.objectPath);
  const [exists] = await file.exists();
  if (!exists) return null;
  const emulatorHost = process.env.STORAGE_EMULATOR_HOST;
  const downloadOptions = new URLSearchParams({ alt: "media" });
  if (downloadFilename) {
    downloadOptions.set(
      "response-content-disposition",
      `attachment; filename="${downloadFilename}"`,
    );
  }
  const [downloadUrl] = emulatorHost
    ? [
        `${emulatorHost}/v0/b/${encodeURIComponent(bucket.name)}/o/${encodeURIComponent(reference.objectPath)}?${downloadOptions}`,
      ]
    : await file.getSignedUrl({
        version: "v4",
        action: "read",
        expires: expiresAt,
        ...(downloadFilename
          ? {
              responseDisposition: `attachment; filename="${downloadFilename}"`,
            }
          : {}),
      });
  return { downloadUrl, expiresAt: expiresAt.toISOString() };
}

export async function deleteCreationMedia(
  firestore,
  bucket,
  userId,
  creationId,
) {
  const sessions = await sessionCollection(firestore, userId)
    .where("creationId", "==", creationId)
    .get();
  const prefixes = [
    `staging/${userId}/${creationId}/`,
    `users/${userId}/creations/${creationId}/`,
  ];

  for (const prefix of prefixes) {
    const [files] = await bucket.getFiles({ prefix });
    await Promise.all(
      files.map((file) => file.delete({ ignoreNotFound: true })),
    );
  }
  await Promise.all(sessions.docs.map((document) => document.ref.delete()));
}
// Uploads, scopes, reads, and deletes user-owned media in cloud storage.
