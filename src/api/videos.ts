import {respondWithJSON} from "./json";

import {type ApiConfig} from "../config";
import type {BunRequest} from "bun";
import {getBearerToken, validateJWT} from "../auth.ts";
import {getVideo, updateVideo, type Video} from "../db/videos.ts";
import {BadRequestError, NotFoundError, UserForbiddenError} from "./errors.ts";
import {randomBytes} from "crypto";
import {basename, extname} from "node:path";

async function getVideoAspectRatio(filePath: string) {
    const proc = Bun.spawn(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', filePath]);
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
        return 0;
    }
    const stdout = await new Response(proc.stdout).text();
    const data = JSON.parse(stdout);
    const width = parseInt(data.streams[0].width);
    const height = parseInt(data.streams[0].height);
    return width / height;
}

async function processVideoForFastStart(inputFilePath: string) {
    const extension = extname(inputFilePath);
    const videoName = basename(inputFilePath, extension);
    const outputFilePath = `/tmp/${videoName}.processed${extension}`;
    const proc = Bun.spawn(['ffmpeg', '-i', inputFilePath, '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', '-f', 'mp4', outputFilePath]);
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
        return null;
    }
    return outputFilePath;
}

function generatePresignedURL(cfg: ApiConfig, key: string, expireTime: number) {
    return cfg.s3Client.presign(key, {expiresIn: expireTime});
}

export function dbVideoToSignedVideo(cfg: ApiConfig, video: Video) {
    if(video.videoURL) {
        video.videoURL = generatePresignedURL(cfg, video.videoURL!, 3600);
    }
    return video;
}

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
    const tempFileName = `${temporaryName}.${extension}`;
    const temporaryPath = `/tmp/${tempFileName}`;

    await Bun.write(temporaryPath, await video.arrayBuffer());

    const aspectRatio = await getVideoAspectRatio(temporaryPath);
    if (aspectRatio === 0) {
        throw new BadRequestError("Invalid video file");
    }
    const processedPath = await processVideoForFastStart(temporaryPath);
    if (!processedPath) {
        throw new Error("Video processing failed.");
    }

    let prefix = 'landscape';
    if (aspectRatio < 0.95) {
        prefix = 'portrait';
    } else if (aspectRatio > 0.95 && aspectRatio < 1.05) {
        prefix = 'other';
    }
    const s3Key = `${prefix}/${basename(processedPath)}`;

    const temporaryFile = Bun.file(processedPath);
    const s3file = cfg.s3Client.file(s3Key, {
        bucket: cfg.s3Bucket,
        type: mediaType
    })
    await s3file.write(temporaryFile);

    videoData.videoURL = s3Key;
    updateVideo(cfg.db, videoData);

    await temporaryFile.delete();

    return respondWithJSON(200, dbVideoToSignedVideo(cfg, videoData));
}
