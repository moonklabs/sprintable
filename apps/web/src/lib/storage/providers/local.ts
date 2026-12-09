import { mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { IStorageService, SignReadOptions, StorageObjectHead } from '@sprintable/core-storage';
import { localStorageConfig, resolveLocalSigningSecret } from '../config';
import { signLocalObject } from '../local-sign';
import { localKnownContentType } from '../local-content-type';

// E-STORAGE-SSOT S1 (D2): local disk provider. OSS zero-config 기본.
// signRead 는 sign 라우트(BE authorize 통과 후)가 발급하는 단기 HMAC capability URL 을
// serve 라우트(`/api/storage/local/...`)로 가리킨다(GCS V4 signed URL 동치).

/** `child` 가 `parent` «안쪽»(같은 경로는 아님)인가 — 접두 글자 비교(`parent + sep`)는 parent 가 `/` 일 때 `//`가 되어 전부 거절하고,
 *  `/a/b` 와 `/a/bc` 같은 이웃도 글자만으로는 헷갈려서 상대 경로로 본다. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

export class LocalDiskStorageService implements IStorageService {
  constructor(
    private readonly root: string = localStorageConfig.root,
    // fail-closed: prod 에서 STORAGE_LOCAL_SIGNING_SECRET 미설정이면 생성 시점에 throw.
    private readonly signingSecret: string = resolveLocalSigningSecret(),
  ) {}

  // path traversal 차단: container/objectPath 를 root 아래로 정규화하고 이탈하면 거부.
  private resolveSafe(container: string, objectPath: string): string {
    const base = resolve(this.root, container);
    const target = resolve(base, objectPath);
    if (target !== base && !target.startsWith(base + sep)) {
      throw new Error('local storage: path traversal blocked');
    }
    return target;
  }

  async putObject(
    container: string,
    objectPath: string,
    body: Buffer,
    _contentType?: string,
  ): Promise<{ url: string }> {
    const target = this.resolveSafe(container, objectPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
    // bare object path → canonicalization no-op(GCS prefix 아님). 저장 메타에 그대로 보관.
    return { url: objectPath };
  }

  /** «없을 때만 쓴다»(create_only). 이미 있으면 false — 확인과 쓰기가 한 동작(`wx`)이라 동시에 두 번 와도 하나만 쓴다. */
  async putObjectIfAbsent(container: string, objectPath: string, body: Buffer): Promise<boolean> {
    const target = this.resolveSafe(container, objectPath);
    await mkdir(dirname(target), { recursive: true });
    try {
      await writeFile(target, body, { flag: 'wx' });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  }

  async signRead(
    container: string,
    objectPath: string,
    opts?: SignReadOptions,
  ): Promise<string> {
    const exp = Date.now() + (opts?.expiresInMs ?? 5 * 60 * 1000);
    const sig = signLocalObject(this.signingSecret, container, objectPath, exp);
    // same-origin 상대 URL — 브라우저가 직접 fetch. serve 라우트가 HMAC 검증.
    // disposition 은 HMAC 비포함(inline↔attachment 변조는 cosmetic·무해)·serve 가 헤더로 반영.
    const qs = new URLSearchParams({ exp: String(exp), sig });
    if (opts?.disposition) qs.set('disposition', opts.disposition);
    return `/api/storage/local/${container}/${objectPath}?${qs.toString()}`;
  }

  async deleteObject(container: string, objectPath: string): Promise<void> {
    try {
      await unlink(this.resolveSafe(container, objectPath));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  async headObject(container: string, objectPath: string): Promise<StorageObjectHead | null> {
    try {
      const s = await stat(this.resolveSafe(container, objectPath));
      // story 5170: the type is judged from the file name (see local-content-type.ts) — null when it is not on the safe list, which `sign-disposition.ts` reads as «download».
      return { size: s.size, contentType: localKnownContentType(objectPath) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  // serve 라우트가 파일 bytes 를 읽을 때 사용(HMAC 검증 후 · 또는 공개 컨테이너).
  // resolveSafe 는 글자만 보는 검사라 «컨테이너 안의 심볼릭 링크가 밖을 가리키는» 경우를 못 막는다 —
  // 읽기 前에 실제 경로(realpath)가 컨테이너 실제 경로 아래인지 한 번 더 본다(밖이면 «없음»으로 답한다).
  async readObject(container: string, objectPath: string): Promise<Buffer | null> {
    try {
      const target = this.resolveSafe(container, objectPath);
      const realRoot = await realpath(this.root);
      const realBase = await realpath(resolve(this.root, container));
      const real = await realpath(target);
      // 컨테이너 자체가 root 밖으로 링크돼 있어도(같은 부류의 탈출) 안 내준다.
      if (!isInside(realRoot, realBase) || !isInside(realBase, real)) return null;
      return await readFile(real);
    } catch (e) {
      // 없음 · 경로 중간이 파일 · 링크 고리 · 디렉터리 = «없는 객체»(404). 권한 등 나머지는 그대로 던져 500.
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EISDIR') return null;
      throw e;
    }
  }
}
