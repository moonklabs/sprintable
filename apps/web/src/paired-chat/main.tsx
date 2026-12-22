// story 5215 — the first file of the bundle `scripts/build-paired-chat.mjs` makes: the web's own chat pages, started with no web server. Nothing of the web app imports it.
import { createRoot } from 'react-dom/client';
import { resolveChatsHref } from '@/lib/nav-v3-destinations';
import { PairedChatApp } from './app';
import { carriedFetch } from './carried-fetch';
import { isChatPath } from './shims/navigation';

let pairedProject: string | null = null;
window.fetch = carriedFetch(window.fetch.bind(window), () => pairedProject);
if (!isChatPath(window.location.pathname)) window.history.replaceState(null, '', resolveChatsHref(undefined));
const locale = navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en';
document.documentElement.lang = locale;
void (locale === 'ko' ? import('../../messages/ko.json') : import('../../messages/en.json')).then((m) => {
  createRoot(document.getElementById('root')!).render(<PairedChatApp locale={locale} messages={m.default as Record<string, unknown>} onMe={(me) => { pairedProject = me.project_id; }} />);
});
