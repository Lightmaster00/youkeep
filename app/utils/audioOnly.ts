/**
 * True for a video downloaded as audio only (the channel's quality choice): its
 * file is an .m4a, with no picture, so players show the thumbnail instead.
 */
export function isAudioOnlyVideo(video: { local_video_path?: string | null } | null | undefined): boolean {
  return /\.m4a$/i.test(video?.local_video_path ?? '');
}
