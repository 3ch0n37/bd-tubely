import {getBearerToken, validateJWT} from "../auth";
import {respondWithJSON} from "./json";
import {getVideo, updateVideo} from "../db/videos";
import type {ApiConfig} from "../config";
import type {BunRequest} from "bun";
import {BadRequestError, NotFoundError, UserForbiddenError} from "./errors";

type Thumbnail = {
  data: ArrayBuffer;
  mediaType: string;
};

const videoThumbnails: Map<string, Thumbnail> = new Map();

export async function handlerGetThumbnail(cfg: ApiConfig, req: BunRequest) {
  const { videoId } = req.params as { videoId?: string };
  if (!videoId) {
    throw new BadRequestError("Invalid video ID");
  }

  const video = getVideo(cfg.db, videoId);
  if (!video) {
    throw new NotFoundError("Couldn't find video");
  }

  const thumbnail = videoThumbnails.get(videoId);
  if (!thumbnail) {
    throw new NotFoundError("Thumbnail not found");
  }

  return new Response(thumbnail.data, {
    headers: {
      "Content-Type": thumbnail.mediaType,
      "Cache-Control": "no-store",
    },
  });
}

export async function handlerUploadThumbnail(cfg: ApiConfig, req: BunRequest) {
  const { videoId } = req.params as { videoId?: string };
  if (!videoId) {
    throw new BadRequestError("Invalid video ID");
  }

  const token = getBearerToken(req.headers);
  const userID = validateJWT(token, cfg.jwtSecret);

  console.log("uploading thumbnail for video", videoId, "by user", userID);

  const formData = await req.formData();
  const thumbnail = formData.get("thumbnail");
  if (!(thumbnail instanceof File)) {
    throw new BadRequestError("Missing thumbnail file");
  }
  const MAX_UPLOAD_SIZE = 10 << 20;
  if (thumbnail.size > MAX_UPLOAD_SIZE) {
      throw new BadRequestError("Thumbnail file too large");
  }
  const mediaType = thumbnail.type;
  const data = await thumbnail.arrayBuffer();

  const videoData = getVideo(cfg.db, videoId);
  if (!videoData) {
    throw new NotFoundError("Couldn't find video");
  }
  if (videoData.userID !== userID) {
    throw new UserForbiddenError("Not authorized to upload thumbnail for this video");
  }

  videoThumbnails.set(videoId, { data, mediaType });

  videoData.thumbnailURL = `http://localhost:${cfg.port}/api/thumbnails/${videoId}`;

  updateVideo(cfg.db, videoData);

  return respondWithJSON(200, videoData);
}
