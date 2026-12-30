import * as Crypto from 'expo-crypto';
import * as ImageManipulator from 'expo-image-manipulator';
import { supabase } from './supabase';
import type { IngestScreenshotResult } from '../types/database';

/**
 * Resize image to max 1024px width, encode as JPEG 80% with base64,
 * compute SHA-256 hash, and upload to the ingest-screenshot Edge Function.
 */
export async function ingestScreenshotUri(
  uri: string,
  exifTimestamp?: string | null,
): Promise<IngestScreenshotResult> {
  const manipulated = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: 1024 } }],
    { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG, base64: true },
  );

  if (!manipulated.base64) {
    throw new Error('Failed to encode image as base64');
  }

  const imageHash = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    manipulated.base64,
  );

  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) {
    throw new Error('Not authenticated');
  }

  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const res = await fetch(`${supabaseUrl}/functions/v1/ingest-screenshot`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      image_base64: manipulated.base64,
      image_hash: imageHash,
      local_timestamp: new Date().toISOString(),
      exif_timestamp: exifTimestamp ?? null,
    }),
  });

  const payload = await res.json();
  if (!res.ok && res.status !== 422) {
    throw new Error(payload.error ?? `Upload failed (${res.status})`);
  }

  return payload as IngestScreenshotResult;
}
