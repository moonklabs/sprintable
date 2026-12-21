import { redirect } from 'next/navigation';
import { DesktopDevices } from '@/components/desktop/desktop-devices';
import { DesktopDownloadCard } from '@/components/desktop/desktop-download-card';
import { PageFrame } from '@/components/ds/page-frame';
import { DesktopPageHead } from '@/components/desktop/desktop-page-head';
import { DesktopScreenTitle } from '@/components/desktop/desktop-screen-title';
import { DesktopSettingsCard } from '@/components/desktop/desktop-settings-card';
import { DesktopOpenAppCard } from '@/components/desktop/desktop-open-app-card';
import { DesktopRemoteControlCard } from '@/components/desktop/desktop-remote-control-card';
import { DesktopRemoteDevices } from '@/components/desktop/desktop-remote-devices';
import { PhoneSessionManagement } from '@/components/desktop/phone-session-management';
import { isDesktopDownloadEnabled } from '@/lib/desktop-download-gate';
import { isEmbeddedServer } from '@/lib/embedded-api-origin';
import { serverHostMode } from '@/lib/server-host-mode';
import { ServerHostAgentCard } from '@/components/desktop/server-host-agent-card';
import { readNavV3FlagsFromEnv } from '@/lib/nav-v3-flags-server';
import { resolveNavV3Destinations } from '@/lib/nav-v3-destinations';

/**
 * story #3807 AC3(페드루 PO 確定 2026-09-11) — dev-app 다운로드 자리. 카드 「범위」
 * 3번이 명시한 후보 중 `/desktop`을 채택(민 AC2 매니페스트 경로
 * `/desktop/updates/macos.json`과 같은 네임스페이스 — 사람 화면·기계 매니페스트가
 * 자매 경로, 새 경로 규약 발명 0). 화면 최소(카드 1개) — UI 재편은 이 카드 범위 밖
 * (선생님 지시, 카드 근거 §3 인용).
 *
 * story #4012(critical·prod 승격 준비, 페드루 PO 確定 2026-09-17 · CHANGES 2026-09-17)
 * — Apple 공증(선생님 몫 ⑧) 완료 전까지 prod에서 이 화면을 끈다. 서버 컴포넌트라 이
 * 판정은 process.env.DESKTOP_DOWNLOAD_ENABLED(서버 전용, NEXT_PUBLIC_ 아님)로 이뤄져
 * 클라이언트 번들에 실리지 않는다 — `apps/web/src/app/page.tsx`(루트 서버 리다이렉트)와
 * 같은 패턴, 대상은 로그인 후 홈. DEPLOY_ENV 재사용은 PO CHANGES로 기각(배포 환경 이름
 * 비교라 공증 뒤 prod에서 켜려면 코드를 고쳐 재배포해야 함 — 전용 키로 cloudbuild.yaml이
 * dev 분기에서만 값을 붙인다).
 *
 * story #4017 CHANGES 1(페드루 PO 지적, 2026-09-22) — 「로그인 후 홈」 목적지를 proxy.ts와
 * 같이 resolveNavV3Destinations(readNavV3FlagsFromEnv()).today.path로 — 하드코딩
 * '/org-briefing'은 TODAY_V3_ENABLED가 나중에 ON이 되면 목적지가 갈리는 조용한 드리프트였다.
 *
 * story 4829 (공개 2-⑥ (나)) — the phone relay needed the Sprintable server on the internet, which the app's own server (local mode, `isEmbeddedServer()`) did not have: there the three phone
 * cards («원격 제어» · «원격 기기» · «세션 관리») were one line of guidance (commit a179a51f8). Hosted mode draws them as before — each card has its own condition, so the hosted children are
 * exactly what they were. story 5185 (12-14): the app's own server now has its own phone relay (relay2), and that relay is paused while the org's «원격 제어» is off — so on the app's own
 * server the «원격 제어» card is drawn (the owner's switch), and the guidance line is gone; «원격 기기» and «세션 관리» stay out (they read the hosted server's relay devices).
 *
 * story 5024 (AC2) — a workspace SERVER HOST (`isServerHost()`: an embedded server with a public address) is the app's own server too, but it IS the middle server a phone relays through, and this page
 * is where its OWNER turns the org's «원격 제어» on (the card's own rule: the switch only for an owner — the server's `can_change` — everyone else reads the state). So there: the page opens
 * without the download switch (a headless server has none), and the phone column draws the «원격 제어» card and nothing else of the phone cards (those wait for the lap on a real
 * server host). The desktop app's own loopback server (`isEmbeddedServer()` without a public address) draws the same one card (story 5185 above).
 */
export default async function DesktopPage() {
  const embedded = isEmbeddedServer();
  const mode = embedded ? await serverHostMode() : ({ host: false } as const); // story 5024 F1: a server host is known by its backend's own answer too — it may not have its public address yet
  const serverHost = mode.host;
  // story 5185 (PO 12-14): the app's own server (`isEmbeddedServer()`) has no download switch — its web process is started by the app, which never sets DESKTOP_DOWNLOAD_ENABLED (measured on the Lane: the person who
  // opened the app landed on the org briefing and never saw the «원격 제어» card, the only place the owner turns the phone relay on). The gate guards the hosted deployment's download cards; on the app's own server the
  // person already HAS the app, so the page opens — with the phone column's switch and the app's own settings, and without the open/download cards unless the switch is on.
  const downloadOn = isDesktopDownloadEnabled(process.env.DESKTOP_DOWNLOAD_ENABLED);
  if (!serverHost && !embedded && !downloadOn) {
    redirect(resolveNavV3Destinations(readNavV3FlagsFromEnv()).today.path);
  }
  const appCards = !embedded || downloadOn; // (a hosted deployment is past the gate only with the switch on, so for it this is always true: unchanged)

  const origin = mode.host ? mode.origin : null; // story 5024 (AC4): the address the card's command gives `--server` — this server's own, from the server's own setting (null: not set yet — the card then says to set it first)
  // story 4889 (W7~W10): the screen is one composition — a head, two columns (left: the app on this Mac · right: the phone), then the connected computers across the full width.
  // Each card keeps its own condition (a card that says nothing draws nothing), so the columns are plain stacks.
  return (
    <>
      {/* 4913: the title is on the app frame's top bar (the org-screen frame rule), the body starts with the note */}
      <DesktopScreenTitle serverHost={serverHost} />
      <PageFrame width="wide">
        <DesktopPageHead serverHost={serverHost} ownServer={embedded && !serverHost} />
        <div className="grid items-start gap-4 lg:grid-cols-2" data-testid="desktop-columns">
          <div className="min-w-0 space-y-4 empty:hidden" data-testid="desktop-col-app">
            {serverHost ? (
              <>
                {/* story 5024 (AC4): a server host has no app to open or download — the way to attach an agent to THIS server is the one card */}
                <ServerHostAgentCard origin={origin} />
                {/* story 5171 (live walk C14): the desktop app's own switches (notices · Dock badge · menu-bar icon · the quick-ask key) are the APP's, not the server's — a window of the app that shows a server host's
                    /desktop (the dev web is one since the Mac move) must still reach them. The card draws itself only inside the app, and only when the app gives its settings: in a browser it draws nothing, so a person at a server host's page sees exactly what they saw. */}
                <DesktopSettingsCard />
              </>
            ) : (
              <>
                {/* story #4763 AC5: «앱 열기» first on a Mac, the download right under it (story 5185: not on the app's own server without the download switch — the person has the app) */}
                {appCards ? (
                  <>
                    <DesktopOpenAppCard />
                    <DesktopDownloadCard />
                  </>
                ) : null}
                {/* story 5038 (C8 · B 설정 칸): inside the desktop app only, and only when the app gives its settings — the app's own switches (notices · Dock badge · menu-bar icon · keep the app on); a browser and an older app draw nothing */}
                <DesktopSettingsCard />
              </>
            )}
          </div>
          <div className="min-w-0 space-y-4 empty:hidden" data-testid="desktop-col-phone">
            {/* story #4535 — the org's «원격 제어» (an owner switches it; everyone else reads its state). story 5185: also on the app's own server — its own phone relay (relay2) is paused while this switch is off, so the
                owner of the app's own server needs the switch HERE (the old «local mode has no phone relay» guidance, story 4829, stopped being true when the own server got its own relay) */}
            <DesktopRemoteControlCard />
            {/* story 5024 AC2: …and on a server host (the only phone card drawn there) — an owner switches it on, the server decides who may */}
            {/* story #4533 — «원격 기기»: my phones as pairs, [빼기] only (the web never pairs) */}
            {embedded ? null : <DesktopRemoteDevices />}
            {/* story #4733 — «세션 관리»: end and start the sessions of a paired computer from the phone app (nothing outside the phone app) */}
            {embedded ? null : <PhoneSessionManagement />}
          </div>
        </div>
        {/* story #4424 — «연결된 기기» (org owner/admin only; nothing for a member) · story 4832: a local install has one computer — nothing to list or disconnect */}
        {embedded ? null : <DesktopDevices />}
      </PageFrame>
    </>
  );
}
