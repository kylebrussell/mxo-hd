/**
 * The landing page (welcome.html; the site's index in a production build, docs/HOSTING.md "Front door"): what this is, a
 * browser check before any game data is fetched, the account forms, the rules, the privacy note and the host's contact.
 * It loads only this small module: the client (play.html) and its game data load after "Play".
 */
import { checkWebGPU, webgpuMessage } from '../platform/fallback';
import { AccountApi } from './api';
import { mountAccountForms } from './account-panel';
import { apiBase, loadWebConfig, type WebConfig } from './config';
import { el, injectFrontdoorStyle } from './style';
import { ABOUT, DEFAULT_RULES, SUPPORTED_BROWSERS, privacyNote } from './texts';

const PLAY = 'play.html';

function card(title: string, id: string, ...body: (Node | string | null)[]): HTMLElement {
  return el('section', { className: 'card', id }, el('h2', { text: title }), el('div', { className: 'body' }, ...body));
}
const paras = (list: string[]) => list.map((t) => el('p', { text: t }));

export function contactLine(c: WebConfig): HTMLElement {
  return c.contact
    ? el('p', {}, 'Contact the host: ', el('a', { href: c.contact.href, target: '_blank', rel: 'noopener', text: c.contact.label }),
      '. Rights holders with a takedown request: please use the same contact.')
    : el('p', { className: 'hint', text: 'The host hasn\'t set a contact link yet ("contact" in mxo-config.json).' });
}

async function main() {
  injectFrontdoorStyle();
  const root = document.getElementById('frontdoor')!;
  const config = await loadWebConfig();
  if (config.name) document.title = config.name;

  const state = el('div', { className: 'state', text: 'Checking your browser…' });
  const detail = el('div');
  const play = el('a', { id: 'play', className: 'btn primary', href: PLAY, text: 'Log in and play' });
  const check = card('Your browser', 'check', state, detail, config.downloadNote ? el('p', { className: 'hint', text: config.downloadNote }) : null, play);

  const forms = mountAccountForms({ api: new AccountApi(apiBase(config)), config, rulesHref: '#rules',
    onSignedUp: () => { play.textContent = 'Log in and play'; play.focus(); } });
  if (location.hash === '#change') forms.show('change');
  if (location.hash === '#reset') forms.show('reset');
  window.addEventListener('hashchange', () => { if (location.hash === '#signup' || location.hash === '#change' || location.hash === '#reset') forms.show(location.hash.slice(1) as 'signup'); });

  root.append(
    el('header', {}, el('div', { className: 'title', text: config.name ?? 'THE MATRIX ONLINE' }), el('p', { className: 'sub', text: 'Back online · in your browser' })),
    el('div', { className: 'grid' },
      el('div', { className: 'stack' }, card('What this is', 'about', ...paras(ABOUT)), check),
      el('div', { className: 'stack', id: 'account' }, forms.el)),
    el('div', { className: 'grid', style: 'margin-top:16px' },
      card('Rules', 'rules', ...paras(config.rules ?? DEFAULT_RULES)),
      card('Privacy', 'privacy', ...paras(privacyNote(config)), contactLine(config))),
    el('footer', { text: 'The Matrix Online is a trademark of its owners. This server runs mxo-hd, an open-source emulator; no game files are sold.' }),
  );

  const gpu = await checkWebGPU();
  if (gpu.ok) {
    check.classList.add('ok');
    state.textContent = 'Your browser can run the client.';
    detail.append(el('p', { className: 'hint', text: `Graphics: ${gpu.adapter}${gpu.bc ? '' : ' (no compressed-texture support: the client decodes textures itself, which is slower)'}` }));
  } else {
    check.classList.add('bad');
    const m = webgpuMessage(gpu);
    state.textContent = m.title;
    detail.append(...paras(m.body.filter((t) => !/install stays/.test(t))),
      el('p', { text: 'Browsers that run it:' }), el('ul', {}, ...SUPPORTED_BROWSERS.map((b) => el('li', { text: b }))),
      el('p', { className: 'hint', text: 'You can still create an account here and play later from a supported browser.' }));
    play.textContent = 'Try anyway';
    play.setAttribute('aria-disabled', 'true');
  }
  (window as any).mxoFrontdoor = { forms, config, gpu };
}

void main();
