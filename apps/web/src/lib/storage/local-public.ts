// local provider의 «공개 컨테이너» — GCS의 public-read avatar 버킷과 같은 뜻(서명 없이 읽힘).
// avatar는 DB(avatar_url)에 영구 주소로 남는 값이라 만료되는 서명 주소를 쓸 수 없다. 공개 범위는
// 정확히 «avatar 컨테이너 안 avatar/ 아래의 이미지 확장자»뿐 — 첨부 등 다른 컨테이너는 서명이 그대로 필요.
// BE `avatar_upload.py`가 같은 컨테이너 이름을 쓴다(env GCS_AVATARS_BUCKET 없으면 'avatars').
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

export function localAvatarContainer(): string {
  return process.env['GCS_AVATARS_BUCKET'] || 'avatars';
}

/** 서명 없이 읽어도 되는 객체면 그 content-type, 아니면 null. */
export function localPublicContentType(container: string, objectPath: string): string | null {
  if (container !== localAvatarContainer()) return null;
  const parts = objectPath.split('/');
  if (parts[0] !== 'avatar' || parts.length < 2) return null;
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.includes('\\'))) return null;
  const ext = parts[parts.length - 1]!.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_TYPES[ext] ?? null;
}
