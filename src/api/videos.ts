import {respondWithJSON} from "./json";

import {type ApiConfig} from "../config";
import type {BunRequest} from "bun";
import {getBearerToken, validateJWT} from "../auth.ts";
import {getVideo, updateVideo} from "../db/videos.ts";
import {BadRequestError, NotFoundError, UserForbiddenError} from "./errors.ts";
import {randomBytes} from "crypto";

export async function handlerUploadVideo(cfg: ApiConfig, req: BunRequest) {
    const MAX_UPLOAD_SIZE = 1 << 30;
    const { videoId } = req.params as { videoId?: string };
    if (!videoId) {
        throw new Error("Invalid video ID");
    }

    const token = getBearerToken(req.headers);
    const userID = validateJWT(token, cfg.jwtSecret);

    console.log(`uploading video ${videoId} by user ${userID}`);

    const videoData = getVideo(cfg.db, videoId);
    if (!videoData) {
        throw new NotFoundError("Video not yet created.");
    }
    if (videoData.userID !== userID) {
        throw new UserForbiddenError("Not authorized to upload this video");
    }

    const formData = await req.formData();
    const video = formData.get("video");
    if (!(video instanceof File)) {
        throw new BadRequestError("Missing video file");
    }
    if (video.size > MAX_UPLOAD_SIZE) {
        throw new BadRequestError("Video file too large");
    }
    const mediaType = video.type;
    if(mediaType !== "video/mp4") {
        throw new BadRequestError("Invalid video file type");
    }
    const extension = mediaType.split("/").pop();
    const temporaryName = randomBytes(32).toString("hex");
    const s3Key = `${temporaryName}.${extension}`;
    const temporaryPath = `/tmp/${s3Key}`;

    await Bun.write(temporaryPath, await video.arrayBuffer());
    const temporaryFile = Bun.file(temporaryPath);
    const s3file = cfg.s3Client.file(s3Key, {
        bucket: cfg.s3Bucket,
        type: mediaType
    })
    await s3file.write(temporaryFile);

    videoData.videoURL = `https://${cfg.s3Bucket}.s3.${cfg.s3Region}.amazonaws.com/${s3Key}`;
    updateVideo(cfg.db, videoData);

    await temporaryFile.delete();

    return respondWithJSON(200, videoData);
}
