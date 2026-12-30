// Ogg Vorbis for browsers that can't decode it themselves (iPhones before iOS
// 18.4); its own file, client/web/lite/vorbis.js, fetched only by those.
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";

/** { channelData: [Float32Array], samplesDecoded, sampleRate } */
export async function decode(bytes) {
  const decoder = new OggVorbisDecoder();
  await decoder.ready;
  try { return await decoder.decodeFile(bytes); } finally { decoder.free(); }
}
