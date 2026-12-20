import AppleTranscription from "@react-native-ai/apple/src/NativeAppleTranscription";
import { File } from "expo-file-system";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type PreparedVoiceTranscription,
  type VoiceTranscriber,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";

function getDeviceLocale(): string {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

function wrapError(
  code: "preparation-failed" | "transcription-failed",
  message: string,
  cause: unknown,
): VoiceTranscriptionError {
  if (cause instanceof VoiceTranscriptionError) {
    return cause;
  }

  return new VoiceTranscriptionError(code, message, { cause });
}

function getNativeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }

  return typeof error.code === "string" ? error.code : undefined;
}

export function getLocalVoiceTranscriber(): VoiceTranscriber | null {
  const locale = getDeviceLocale();
  if (!AppleTranscription.isAvailable(locale)) return null;
  // One transcriber per foreground session. Recheck assets after returning to
  // the app or after a native failure, not before every recording.
  let prepared: PreparedVoiceTranscription | undefined;
  return {
    async prepare({ signal }) {
      throwIfVoiceTranscriptionAborted(signal);
      if (prepared) return prepared;
      try {
        const supportedLocale = await AppleTranscription.prepare(locale);
        throwIfVoiceTranscriptionAborted(signal);
        prepared = {
          locale: supportedLocale,
          async transcribe(uri, options) {
            try {
              return await transcribeVoiceRecording(uri, supportedLocale, options);
            } catch (error) {
              if (!options.signal.aborted) prepared = undefined;
              throw error;
            }
          },
        };
        return prepared;
      } catch (error) {
        throwIfVoiceTranscriptionAborted(signal);
        if (getNativeErrorCode(error) === "AppleTranscriptionUnsupportedLocale") {
          throw new VoiceTranscriptionError(
            "unsupported-locale",
            "Voice transcription does not support this device language.",
            { cause: error },
          );
        }
        throw wrapError(
          "preparation-failed",
          "Voice transcription could not prepare this language.",
          error,
        );
      }
    },
  };
}

async function transcribeVoiceRecording(
  uri: string,
  locale: string,
  { signal }: VoiceTranscriptionOptions,
): Promise<string> {
  try {
    throwIfVoiceTranscriptionAborted(signal);
    const audio = await new File(uri).arrayBuffer();
    throwIfVoiceTranscriptionAborted(signal);
    const result = await AppleTranscription.transcribe(audio, locale);
    throwIfVoiceTranscriptionAborted(signal);
    return result.segments
      .map((segment) => segment.text)
      .join(" ")
      .trim();
  } catch (error) {
    throwIfVoiceTranscriptionAborted(signal);
    throw wrapError("transcription-failed", "Voice transcription failed.", error);
  }
}
