// story 5215 — the rule «which picture may go through the optimizer» and the optimizer's own list must say the same. The judge here is Next's matcher, the one `/_next/image` asks before it reads anything.
import { describe, expect, it } from 'vitest';
import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern';
import nextConfig from '../../next.config';
import { canOptimizePicture, OPTIMIZED_PICTURE_HOSTS } from './optimizable-picture';

const images = nextConfig.images ?? {};
const optimizerTakes = (address: string) => hasRemoteMatch(images.domains ?? [], (images.remotePatterns ?? []) as Parameters<typeof hasRemoteMatch>[1], new URL(address));

describe('canOptimizePicture', () => {
  it('the optimizer\'s list in next.config.ts and this list name the same hosts, and neither is empty', () => {
    // the whole entry is compared: a path, a port or a query added to one of them makes the rule here too wide
    expect(images.remotePatterns).toEqual(OPTIMIZED_PICTURE_HOSTS.map((hostname) => ({ protocol: 'https', hostname })));
    expect(OPTIMIZED_PICTURE_HOSTS.length).toBeGreaterThan(0);
    expect(images.domains).toBeUndefined();
  });

  it.each([
    ['https://storage.googleapis.com/bucket/org/a/p.jpg?X-Goog-Expires=300&X-Goog-Signature=ab', true],
    ['http://storage.googleapis.com/bucket/p.jpg', false],
    ['https://storage.googleapis.com.example.com/p.jpg', false],
    ['https://bucket.storage.googleapis.com/p.jpg', false],
    ['https://bucket.s3.us-east-1.amazonaws.com/p.jpg?X-Amz-Signature=ab', false],
    ['http://minio.local:9000/bucket/p.jpg?X-Amz-Signature=ab', false],
    ['http://127.0.0.1:53065/api/storage/local/c/p.jpg?exp=1&sig=x', false],
    ['https://team.example.com/api/storage/local/c/p.jpg?exp=1&sig=x', false],
  ])('%s → %s, as the optimizer itself answers', (address, takes) => {
    expect(optimizerTakes(address)).toBe(takes);
    expect(canOptimizePicture(address)).toBe(takes);
  });

  it('an address on this server is drawn as it is', () => {
    expect(canOptimizePicture('/api/storage/local/c/p.jpg?exp=1&sig=x')).toBe(false);
    expect(canOptimizePicture('//storage.googleapis.com/p.jpg')).toBe(false);
    expect(canOptimizePicture('blob:sprintable-paired://a/b')).toBe(false);
    expect(canOptimizePicture('')).toBe(false);
  });
});
