import { Router } from "express";
import {
  getCreations,
  getCurrentUser,
  getGooglePhotosPickerItems,
  getGooglePhotosPickerSession,
  getGooglePhotosStatus,
  getOneCreation,
  getMediaDownloadUrl,
  patchCreation,
  patchCurrentUser,
  postCreation,
  postCompleteMediaUpload,
  postMediaUpload,
  postGooglePhotosAuthorization,
  postGooglePhotosImport,
  postGooglePhotosSave,
  postGooglePhotosPickerSession,
  removeCreation,
  deleteGooglePhotosConnection,
  deleteGooglePhotosPicker,
} from "../controllers/firestoreController.js";
import {
  postCreationTranscription,
  patchCreationTranscription,
  postCreationReview,
} from "../controllers/agentWorkflowController.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireFirebaseUser } from "../middleware/requireFirebaseUser.js";
import {
  validateCreation,
  validateCreationQuery,
} from "../middleware/validateCreation.js";
import { validateBody } from "../middleware/validateBody.js";
import {
  validateTranscriptionEdit,
  validateTranscriptionRequest,
} from "../middleware/validateTranscription.js";
import { validateCreationReview } from "../middleware/validateCreationReview.js";
import { loadConfig } from "../config/env.js";
import {
  validateMediaKind,
  validateMediaUpload,
} from "../middleware/validateMediaUpload.js";

const router = Router();

router.get("/users/me", requireFirebaseUser, asyncHandler(getCurrentUser));
router.get(
  "/google-photos/connection",
  requireFirebaseUser,
  asyncHandler(getGooglePhotosStatus),
);
router.post(
  "/google-photos/oauth/authorize",
  requireFirebaseUser,
  asyncHandler(postGooglePhotosAuthorization),
);
router.delete(
  "/google-photos/connection",
  requireFirebaseUser,
  asyncHandler(deleteGooglePhotosConnection),
);
router.post(
  "/creations/:creationId/google-photos/sessions",
  requireFirebaseUser,
  asyncHandler(postGooglePhotosPickerSession),
);
router.get(
  "/google-photos/sessions/:sessionId",
  requireFirebaseUser,
  asyncHandler(getGooglePhotosPickerSession),
);
router.get(
  "/google-photos/sessions/:sessionId/media-items",
  requireFirebaseUser,
  asyncHandler(getGooglePhotosPickerItems),
);
router.delete(
  "/google-photos/sessions/:sessionId",
  requireFirebaseUser,
  asyncHandler(deleteGooglePhotosPicker),
);
router.post(
  "/creations/:creationId/google-photos/sessions/:sessionId/import",
  requireFirebaseUser,
  validateBody,
  asyncHandler(postGooglePhotosImport),
);
router.post(
  "/creations/:creationId/google-photos/save",
  requireFirebaseUser,
  validateBody,
  asyncHandler(postGooglePhotosSave),
);
router.post(
  "/creations/:creationId/transcription",
  requireFirebaseUser,
  validateBody,
  validateTranscriptionRequest,
  asyncHandler((request, response) =>
    postCreationTranscription(request, response, loadConfig()),
  ),
);
router.patch(
  "/creations/:creationId/transcription",
  requireFirebaseUser,
  validateBody,
  validateTranscriptionEdit,
  asyncHandler(patchCreationTranscription),
);
router.post(
  "/creations/:creationId/review",
  requireFirebaseUser,
  validateBody,
  validateCreationReview,
  asyncHandler(postCreationReview),
);
router.patch(
  "/users/me",
  requireFirebaseUser,
  validateBody,
  asyncHandler(patchCurrentUser),
);
router.get(
  "/creations",
  requireFirebaseUser,
  validateCreationQuery,
  asyncHandler(getCreations),
);
router.get(
  "/creations/:creationId",
  requireFirebaseUser,
  asyncHandler(getOneCreation),
);
router.post(
  "/creations",
  requireFirebaseUser,
  validateBody,
  validateCreation(),
  asyncHandler(postCreation),
);
router.patch(
  "/creations/:creationId",
  requireFirebaseUser,
  validateBody,
  validateCreation({ partial: true }),
  asyncHandler(patchCreation),
);
router.delete(
  "/creations/:creationId",
  requireFirebaseUser,
  asyncHandler(removeCreation),
);
router.post(
  "/creations/:creationId/media/:mediaKind/uploads",
  requireFirebaseUser,
  validateMediaKind,
  validateBody,
  validateMediaUpload,
  asyncHandler(postMediaUpload),
);
router.post(
  "/creations/:creationId/media/uploads/:uploadId/complete",
  requireFirebaseUser,
  asyncHandler(postCompleteMediaUpload),
);
router.get(
  "/creations/:creationId/media/:mediaKind/download-url",
  requireFirebaseUser,
  validateMediaKind,
  asyncHandler(getMediaDownloadUrl),
);

export default router;
// Declares protected routes for creation and media resources stored in Firestore.
