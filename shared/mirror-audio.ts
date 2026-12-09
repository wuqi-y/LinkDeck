// Raw PCM avoids container initialization segments and works in WebKit without
// MediaSource, media URLs or granting the replay frame permission to run scripts.
export const MIRROR_AUDIO_RATE = 24000;
export const MIRROR_AUDIO_FRAMES = 2048;
export const MIRROR_AUDIO_MAX_BLOCKS = 6;
